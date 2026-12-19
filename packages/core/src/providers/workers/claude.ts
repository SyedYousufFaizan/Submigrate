// Claude worker (SPEC §10.2, D15): manual tool loop on the Messages API.
// Follows the claude-api skill (typescript/claude-api/tool-use.md → Streaming Manual Loop).
import Anthropic from "@anthropic-ai/sdk";
import type { ClaudeEffort } from "@submigrate/schemas";
import type { Config } from "../../config";
import { workerCost } from "../../util/cost";
import { RunCancelledError, throwIfCancelled } from "../../util/cancel";
import { runTool, type ToolDef, type WorkerClient, type WorkerConversation, type WorkerSendOptions, type WorkerSendResult } from "./types";

const MAX_TOKENS = 64_000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class ToolInputTruncatedError extends Error {
  override name = "ToolInputTruncatedError";
}

export interface ClaudeWorkerOptions {
  /** Inject a client (tests). */
  client?: Anthropic;
}

export class ClaudeWorker implements WorkerClient {
  readonly label: string;
  readonly model: string;
  private readonly effort: ClaudeEffort;
  private readonly client: Anthropic;

  constructor(
    private readonly cfg: Config,
    opts: ClaudeWorkerOptions = {},
  ) {
    if (cfg.worker.kind !== "claude") throw new Error("ClaudeWorker needs a claude WorkerSpec");
    this.model = cfg.worker.model;
    this.effort = cfg.worker.effort;
    this.label = "claude:" + this.model;
    const key = cfg.secrets.anthropicApiKey;
    // No key → zero-arg client picks up `ant auth login` (or ANTHROPIC_AUTH_TOKEN).
    this.client = opts.client ?? (key ? new Anthropic({ apiKey: key }) : new Anthropic());
  }

  startConversation(system: string, tools: ToolDef[]): WorkerConversation {
    return { provider: "claude", system, tools, messages: [] };
  }

  async send(conv: WorkerConversation, userText: string, opts: WorkerSendOptions): Promise<WorkerSendResult> {
    const messages = conv.messages as Anthropic.Beta.BetaMessageParam[];
    messages.push({ role: "user", content: userText });
    opts.onMessage?.(messages[messages.length - 1]);

    const tools: Anthropic.Beta.BetaTool[] = conv.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
      strict: true,
      eager_input_streaming: true,
    }));

    const usage = { input: 0, output: 0 };
    let turns = 0;
    let jsonRetries = 0;
    let finalText = "";
    let stopReason = "max_turns";

    while (turns < opts.maxTurns) {
      throwIfCancelled(opts.signal);
      const stream = this.client.beta.messages.stream({
        model: this.model,
        max_tokens: MAX_TOKENS,
        system: conv.system,
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: { type: "auto" as const } } : {}),
        thinking: { type: "adaptive" },
        output_config: { effort: this.effort },
        betas: [FALLBACK_BETA],
        fallbacks: "default",
      }, opts.signal ? { signal: opts.signal } : undefined);
      if (opts.onText) {
        const onText = opts.onText;
        stream.on("text", (delta) => onText(delta));
      }

      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await stream.finalMessage();
        jsonRetries = 0;
      } catch (err) {
        if (opts.signal?.aborted) throw new RunCancelledError();
        // Unparseable eager tool input or a dropped connection: re-issue the turn. API errors are rethrown.
        if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
        continue;
      }
      turns++;
      const u = message.usage;
      usage.input += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      usage.output += u.output_tokens ?? 0;
      stopReason = message.stop_reason ?? "unknown";

      const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      const text = message.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");

      // A refusal can cut a tool_use off mid-input: never run that turn's tools.
      if (stopReason === "refusal") {
        if (toolUses.length === 0) {
          messages.push({ role: "assistant", content: message.content });
          opts.onMessage?.(messages[messages.length - 1]);
        }
        finalText = text;
        break;
      }
      // A tool input cut off at max_tokens can parse as a valid partial object: don't run it.
      if (stopReason === "max_tokens" && toolUses.length > 0) {
        throw new ToolInputTruncatedError("Claude tool input truncated at max_tokens (" + MAX_TOKENS + ")");
      }

      // Append the full content (thinking blocks included) unchanged.
      messages.push({ role: "assistant", content: message.content });
      opts.onMessage?.(messages[messages.length - 1]);

      if (stopReason === "pause_turn") continue;
      if (toolUses.length === 0) {
        finalText = text;
        break;
      }

      // Run every tool call of this turn; return ALL results in ONE user message.
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of toolUses) {
        throwIfCancelled(opts.signal);
        const r = await runTool(conv.tools, call.name, call.input, opts.onTool);
        results.push({ type: "tool_result", tool_use_id: call.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
      }
      messages.push({ role: "user", content: results });
      opts.onMessage?.(messages[messages.length - 1]);
      finalText = text;
      stopReason = "max_turns";
    }

    return { finalText, usage, turns, stopReason, costUsd: workerCost(this.model, usage.input, usage.output, this.cfg.prices.workers) };
  }
}
