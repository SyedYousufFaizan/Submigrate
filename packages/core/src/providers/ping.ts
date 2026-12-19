// `submigrate ping` (and --probe): one tiny Savant call + one tiny worker call. Never throws.
import OpenAI from "openai";
import type { SavantUsage } from "@submigrate/schemas";
import { requireSubqKey, type Config } from "../config";
import { SavantClient } from "./savant";
import { createWorker } from "./workers/index";
import { OpenAICompatWorker } from "./workers/openai";
import type { ToolDef, WorkerClient } from "./workers/types";

export const PING_TASK = "Reply with exactly: pong";

export type SavantPing =
  | {
      ok: true;
      model: string;
      reply: string;
      usage: SavantUsage | null;
      usageKeys: string[];
      ttftMs: number | null;
      durationMs: number;
      costUsd: number;
    }
  | { ok: false; error: string };

export type WorkerPing =
  | { ok: true; label: string; reply: string; usage: { input: number; output: number } }
  | { ok: false; label: string; error: string };

export interface PingResult {
  savant: SavantPing;
  worker: WorkerPing;
}

export interface PingOptions {
  fetch?: typeof fetch;
  /** Inject a worker (tests). */
  worker?: WorkerClient;
}

/** Flattened key paths of an object ("prompt_tokens_details.cached_tokens"). Names only, never values. */
export function keyPaths(v: unknown, prefix = ""): string[] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return prefix ? [prefix] : [];
  const out: string[] = [];
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const p = prefix ? prefix + "." + k : k;
    if (val && typeof val === "object" && !Array.isArray(val)) out.push(...keyPaths(val, p));
    else out.push(p);
  }
  return out;
}

/** Removes anything that looks like a credential from an error message. */
export function redactSecrets(msg: string, cfg?: Config): string {
  let out = msg;
  const s = cfg?.secrets;
  for (const v of [s?.subqApiKey, s?.anthropicApiKey, s?.openaiApiKey, s?.geminiApiKey]) {
    if (v && v.length >= 6) out = out.split(v).join("[redacted]");
  }
  out = out.replace(/\b(sk|pk|rk|key|subq|sq)[-_][A-Za-z0-9_\-]{8,}/gi, "[redacted]");
  out = out.replace(/\bAIza[0-9A-Za-z_\-]{20,}/g, "[redacted]");
  out = out.replace(/(bearer\s+)[A-Za-z0-9._\-]{8,}/gi, "$1[redacted]");
  out = out.replace(/\b[A-Za-z0-9_\-]{40,}\b/g, "[redacted]");
  return out;
}

function msgOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function pingSavant(cfg: Config, opts: { fetch?: typeof fetch; stream?: boolean } = {}): Promise<SavantPing> {
  try {
    const client = new SavantClient(cfg, { fetch: opts.fetch, stream: opts.stream });
    const r = await client.ping();
    return {
      ok: true,
      model: cfg.subq.model,
      reply: r.text.trim(),
      usage: r.record.usage,
      usageKeys: keyPaths(r.rawUsage),
      ttftMs: r.record.ttftMs,
      durationMs: r.record.durationMs,
      costUsd: r.record.costUsd,
    };
  } catch (err) {
    return { ok: false, error: redactSecrets(msgOf(err), cfg) };
  }
}

export async function pingWorker(cfg: Config, opts: PingOptions = {}): Promise<WorkerPing> {
  let label = cfg.worker.kind === "savant-low" || cfg.worker.kind === "savant" ? cfg.worker.kind : cfg.worker.kind + ":" + cfg.worker.model;
  try {
    const worker = opts.worker ?? createWorker(cfg, { fetch: opts.fetch });
    if (cfg.worker.kind === "savant") label = "savant (checked through savant-low)";
    else label = worker.label;
    const conv = worker.startConversation("You are a connectivity check. Follow the user's instruction exactly.", []);
    const r = await worker.send(conv, PING_TASK, {
      maxTurns: 1,
      onTool: async () => ({ content: "no tools in ping", isError: true }),
    });
    return { ok: true, label, reply: r.finalText.trim(), usage: r.usage };
  } catch (err) {
    return { ok: false, label, error: redactSecrets(msgOf(err), cfg) };
  }
}

export async function ping(cfg: Config, opts: PingOptions = {}): Promise<PingResult> {
  const [savant, worker] = await Promise.all([pingSavant(cfg, opts), pingWorker(cfg, opts)]);
  return { savant, worker };
}

// ───────────────────────── --probe (SPEC §9.6 items 1–5) ─────────────────────────

export interface ProbeFinding {
  name: string;
  ok: boolean;
  detail: string;
}

/** Extra checks against the real SubQ API. Each finding is independent; never throws. */
export async function probe(cfg: Config, opts: { fetch?: typeof fetch } = {}): Promise<ProbeFinding[]> {
  const out: ProbeFinding[] = [];

  // 1. Non-streaming usage presence.
  const ns = await pingSavant(cfg, { fetch: opts.fetch, stream: false });
  out.push(
    ns.ok
      ? {
          name: "non-streaming usage",
          ok: ns.usage !== null,
          detail: ns.usage
            ? "usage present; keys: " + ns.usageKeys.join(", ") + "; " + JSON.stringify(ns.usage)
            : "no usage object in non-streaming response",
        }
      : { name: "non-streaming usage", ok: false, detail: ns.error },
  );

  // 2. max_tokens vs max_completion_tokens; does completion_tokens include reasoning?
  for (const field of ["max_tokens", "max_completion_tokens"] as const) {
    try {
      const client = new OpenAI({ apiKey: requireSubqKey(cfg), baseURL: cfg.subq.baseURL, maxRetries: 0, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
      const resp = (await client.chat.completions.create({
        model: cfg.subq.model,
        messages: [{ role: "user", content: "Count from 1 to 200, separated by spaces." }],
        reasoning_effort: "low",
        [field]: 60,
      } as never)) as unknown as Record<string, unknown>;
      const choice = (Array.isArray(resp.choices) ? resp.choices[0] : undefined) as Record<string, unknown> | undefined;
      const u = (resp.usage ?? {}) as Record<string, unknown>;
      const ctd = (u.completion_tokens_details ?? {}) as Record<string, unknown>;
      out.push({
        name: field + "=60",
        ok: true,
        detail:
          "accepted; finish_reason=" + String(choice?.finish_reason) +
          " completion_tokens=" + String(u.completion_tokens) +
          " reasoning_tokens=" + String(ctd.reasoning_tokens ?? u.reasoning_tokens ?? "n/a") +
          " (if completion_tokens ≤ 60 while reasoning_tokens > 0, reasoning is included in completion_tokens)",
      });
    } catch (err) {
      out.push({ name: field + "=60", ok: false, detail: redactSecrets(msgOf(err), cfg) });
    }
  }

  // 3. Tool calling through the savant-low worker path.
  try {
    const tool: ToolDef = {
      name: "record_number",
      description: "Records a number.",
      inputSchema: {
        type: "object",
        properties: { n: { type: "integer", description: "the number to record" } },
        required: ["n"],
        additionalProperties: false,
      },
      parse: (input) => {
        const n = (input as { n?: unknown } | null)?.n;
        return typeof n === "number" ? { ok: true, value: { n } } : { ok: false, error: "n must be a number" };
      },
    };
    const lowCfg = Object.create(cfg) as Config;
    Object.defineProperty(lowCfg, "worker", { value: { kind: "savant-low" }, enumerable: true });
    const worker = new OpenAICompatWorker(lowCfg, { fetch: opts.fetch });
    const calls: unknown[] = [];
    const conv = worker.startConversation("You can call tools. Use them when asked.", [tool]);
    const r = await worker.send(conv, "Call the record_number tool with n=42, then reply with the word done.", {
      maxTurns: 3,
      onTool: async (_name, input) => {
        calls.push(input);
        return { content: "recorded" };
      },
    });
    out.push({
      name: "tool calling (savant-low)",
      ok: calls.length > 0,
      detail:
        calls.length > 0
          ? "tool called " + calls.length + "x with " + JSON.stringify(calls[0]) + "; final reply: " + JSON.stringify(r.finalText.slice(0, 80)) + "; turns=" + r.turns
          : "no tool call; reply: " + JSON.stringify(r.finalText.slice(0, 120)) + "; stop=" + r.stopReason,
    });
  } catch (err) {
    out.push({ name: "tool calling (savant-low)", ok: false, detail: redactSecrets(msgOf(err), cfg) });
  }
  return out;
}
