// OpenAI-compatible workers (SPEC §10.3): OpenAI, Gemini (OpenAI endpoint) and savant-low (SubQ, no prefix).
import OpenAI from "openai";
import { requireSubqKey, ConfigError, type Config } from "../../config";
import { workerCost } from "../../util/cost";
import { raceCancel, RunCancelledError, throwIfCancelled } from "../../util/cancel";
import type { RateLimiter } from "../ratelimit";
import { runTool, type ToolDef, type WorkerClient, type WorkerConversation, type WorkerSendOptions, type WorkerSendResult } from "./types";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";
const SAVANT_LOW_MAX_TOKENS = 32_000;

type Kind = "openai" | "gemini" | "savant-low";

export interface OpenAIWorkerOptions {
  fetch?: typeof fetch;
  /** Shared SubQ limiter (savant-low only). */
  limiter?: RateLimiter;
}

type Msg = Record<string, unknown>;

export class OpenAICompatWorker implements WorkerClient {
  readonly label: string;
  readonly model: string;
  readonly kind: Kind;
  private readonly client: OpenAI;
  private readonly limiter?: RateLimiter;

  constructor(
    private readonly cfg: Config,
    opts: OpenAIWorkerOptions = {},
  ) {
    const w = cfg.worker;
    const fetchOpt = opts.fetch ? { fetch: opts.fetch } : {};
    if (w.kind === "openai") {
      const apiKey = cfg.secrets.openaiApiKey;
      if (!apiKey) throw new ConfigError("OPENAI_API_KEY is not set (needed for the openai worker)");
      this.client = new OpenAI({ apiKey, ...(w.baseURL ? { baseURL: w.baseURL } : {}), ...fetchOpt });
      this.model = w.model;
    } else if (w.kind === "gemini") {
      const apiKey = cfg.secrets.geminiApiKey;
      if (!apiKey) throw new ConfigError("GEMINI_API_KEY is not set (needed for the gemini worker)");
      this.client = new OpenAI({ apiKey, baseURL: GEMINI_BASE_URL, ...fetchOpt });
      this.model = w.model;
    } else if (w.kind === "savant-low") {
      this.client = new OpenAI({ apiKey: requireSubqKey(cfg), baseURL: cfg.subq.baseURL, maxRetries: 2, ...fetchOpt });
      this.model = cfg.subq.model;
      this.limiter = opts.limiter;
    } else {
      throw new Error("OpenAICompatWorker cannot run worker kind " + w.kind);
    }
    this.kind = w.kind;
    this.label = w.kind === "savant-low" ? "savant-low" : w.kind + ":" + this.model;
  }

  startConversation(system: string, tools: ToolDef[]): WorkerConversation {
    return { provider: this.kind, system, tools, messages: [] };
  }

  async send(conv: WorkerConversation, userText: string, opts: WorkerSendOptions): Promise<WorkerSendResult> {
    const messages = conv.messages as Msg[];
    messages.push({ role: "user", content: userText });
    opts.onMessage?.(messages[messages.length - 1]);
    const tools = conv.tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
        ...(this.kind === "openai" ? { strict: true } : {}),
      },
    }));

    const usage = { input: 0, output: 0 };
    let turns = 0;
    let finalText = "";
    let stopReason = "max_turns";

    while (turns < opts.maxTurns) {
      // savant-low: SubQ, no prefix, reasoning_effort low, never temperature.
      const body: Record<string, unknown> = {
        model: this.model,
        messages: [{ role: "system", content: conv.system }, ...messages],
        ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
        ...(this.kind === "savant-low" ? { reasoning_effort: "low", max_tokens: SAVANT_LOW_MAX_TOKENS } : {}),
      };
      throwIfCancelled(opts.signal);
      const est = Math.ceil(JSON.stringify(body).length / 4);
      let release: (() => void) | undefined;
      if (this.limiter) {
        const acquiring = this.limiter.acquire(est);
        try {
          release = await raceCancel(acquiring, opts.signal);
        } catch (e) {
          void acquiring.then((r) => r()); // cancelled while waiting: give the slot back once it arrives
          throw e;
        }
      }
      let resp: Record<string, unknown>;
      try {
        resp = (await this.client.chat.completions.create(body as never, opts.signal ? { signal: opts.signal } : undefined)) as unknown as Record<string, unknown>;
      } catch (err) {
        if (opts.signal?.aborted) throw new RunCancelledError();
        throw err;
      } finally {
        release?.();
      }
      turns++;
      const u = (resp.usage ?? {}) as Record<string, unknown>;
      usage.input += typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0;
      usage.output += typeof u.completion_tokens === "number" ? u.completion_tokens : 0;

      const choice = (Array.isArray(resp.choices) ? resp.choices[0] : undefined) as Record<string, unknown> | undefined;
      const msg = (choice?.message ?? {}) as Record<string, unknown>;
      stopReason = typeof choice?.finish_reason === "string" ? choice.finish_reason : "unknown";
      const content = typeof msg.content === "string" ? msg.content : "";
      const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []) as Record<string, unknown>[];
      if (content && opts.onText) opts.onText(content);

      const assistant: Msg = { role: "assistant", content: content || null };
      if (toolCalls.length > 0) assistant.tool_calls = toolCalls;
      messages.push(assistant);
      opts.onMessage?.(assistant);

      if (toolCalls.length === 0) {
        finalText = content;
        break;
      }
      for (const call of toolCalls) {
        throwIfCancelled(opts.signal);
        const fn = (call.function ?? {}) as Record<string, unknown>;
        const name = typeof fn.name === "string" ? fn.name : "";
        let input: unknown;
        let r: { content: string; isError: boolean };
        try {
          input = typeof fn.arguments === "string" && fn.arguments.trim() ? JSON.parse(fn.arguments) : {};
          r = await runTool(conv.tools, name, input, opts.onTool);
        } catch {
          r = { content: "INVALID_JSON: tool arguments were not valid JSON — re-issue the call", isError: true };
        }
        const toolMsg = { role: "tool", tool_call_id: call.id, content: r.isError ? "ERROR: " + r.content : r.content };
        messages.push(toolMsg);
        opts.onMessage?.(toolMsg);
      }
      finalText = content;
      stopReason = "max_turns";
    }

    return { finalText, usage, turns, stopReason, costUsd: workerCost(this.model, usage.input, usage.output, this.cfg.prices.workers) };
  }
}
