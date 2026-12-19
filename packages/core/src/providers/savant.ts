// Savant provider (SPEC §9). OpenAI-compatible SDK pointed at SubQ.
import { Buffer } from "node:buffer";
import OpenAI from "openai";
import type { SavantCallRecord, SavantEffort, SavantPurpose, SavantUsage } from "@submigrate/schemas";
import { requireSubqKey, type Config } from "../config";
import { SYSTEM_PROMPT } from "../llm/system-prompt";
import { savantCost } from "../util/cost";
import { raceCancel, RunCancelledError } from "../util/cancel";
import { RateLimiter } from "./ratelimit";

const MiB = 1024 * 1024;
export const MAX_REQUEST_BYTES = 22 * MiB;
const BACKOFF_MS = [5_000, 10_000, 20_000, 40_000];
const MAX_429_TRIES = 5;
const MAX_5XX_TRIES = 3;
const MAX_RETRY_AFTER_MS = 120_000;

export class PayloadTooLargeError extends Error {
  override name = "PayloadTooLargeError";
}

/** A Savant call failed after retries (or with a non-retryable status). */
export class SavantError extends Error {
  override name = "SavantError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface SavantPrefix {
  text: string;
  estTokens: number;
  cacheKey: string;
}

export interface SavantCallRequest {
  purpose: SavantPurpose;
  prefix?: SavantPrefix;
  taskText: string;
  effort: SavantEffort;
  maxTokens: number;
  /** Override the warm/cold decision (default: warm if a prefix call already succeeded in this client). */
  warm?: boolean;
  /** Cancel the call: an in-flight request is aborted and RunCancelledError is thrown (a call record with the error is still written). */
  signal?: AbortSignal;
}

export interface SavantCallResult {
  text: string;
  record: SavantCallRecord;
  warm: boolean;
  /** The usage object exactly as the API returned it (for docs/API_NOTES.md), or null. */
  rawUsage: Record<string, unknown> | null;
}

export interface SavantClientOptions {
  onRecord?: (rec: SavantCallRecord) => void | Promise<void>;
  onLog?: (level: "info" | "warn", msg: string) => void;
  /** First record number (resume a run). Default 1. */
  startN?: number;
  fetch?: typeof fetch;
  limiter?: RateLimiter;
  /** Override cfg.subq.stream (e.g. for probes). */
  stream?: boolean;
  /** Bill reasoning tokens on top of completion tokens (only if the API reports them separately). */
  reasoningSeparate?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** Rough local estimate (labelled "est." wherever shown). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const SYSTEM_EST = estimateTokens(SYSTEM_PROMPT);

function nonNegInt(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
}

/** Maps the raw OpenAI-style usage object to SavantUsage (SPEC §9.2). */
export function mapUsage(raw: unknown): SavantUsage | null {
  const u = obj(raw);
  if (!u) return null;
  const ptd = obj(u.prompt_tokens_details);
  const ctd = obj(u.completion_tokens_details);
  return {
    promptTokens: nonNegInt(u.prompt_tokens),
    cachedTokens: nonNegInt(ptd?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens),
    completionTokens: nonNegInt(u.completion_tokens),
    reasoningTokens: nonNegInt(ctd?.reasoning_tokens ?? u.reasoning_tokens),
  };
}

function hasText(v: unknown): boolean {
  if (typeof v === "string") return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  return v !== null && v !== undefined && typeof v === "object";
}

function retryAfterMs(err: InstanceType<typeof OpenAI.APIError>, now: number): number | null {
  const h = err.headers?.get?.("retry-after");
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, secs * 1000));
  const at = Date.parse(h);
  if (Number.isFinite(at)) return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - now));
  return null;
}

function errMessage(err: unknown): string {
  if (err instanceof OpenAI.APIError) {
    return (err.status ? "HTTP " + err.status + ": " : "") + err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

export class SavantClient {
  private readonly client: OpenAI;
  private readonly limiter: RateLimiter;
  private readonly stream: boolean;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private nextN: number;
  private prefixCallsDone = 0;

  constructor(
    private readonly cfg: Config,
    private readonly opts: SavantClientOptions = {},
  ) {
    this.client = new OpenAI({
      apiKey: requireSubqKey(cfg),
      baseURL: cfg.subq.baseURL,
      maxRetries: 0, // we retry ourselves (SPEC §9.3)
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    this.limiter = opts.limiter ?? new RateLimiter({ tpm: cfg.subq.inputTPM, maxConcurrent: cfg.subq.maxConcurrent });
    this.stream = opts.stream ?? cfg.subq.stream;
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
    this.nextN = opts.startN ?? 1;
  }

  /** The record number the next call will get. */
  get n(): number {
    return this.nextN;
  }

  /** Tiny no-prefix call used by `submigrate ping`. */
  ping(): Promise<SavantCallResult> {
    return this.call({ purpose: "ping", taskText: "Reply with exactly: pong", effort: "low", maxTokens: 2000 });
  }

  async call(req: SavantCallRequest): Promise<SavantCallResult> {
    const signal = req.signal;
    if (signal?.aborted) throw new RunCancelledError();
    const n = this.nextN++;
    const startedAtMs = this.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const warm = req.prefix ? (req.warm ?? this.prefixCallsDone > 0) : false;
    const userContent = req.prefix ? req.prefix.text + "\n\n=== CURRENT TASK ===\n" + req.taskText : req.taskText;

    // Never temperature. Never tools/response_format here.
    const body: Record<string, unknown> = {
      model: this.cfg.subq.model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
      reasoning_effort: req.effort,
      max_tokens: req.maxTokens,
    };
    if (req.prefix) body.prompt_cache_key = req.prefix.cacheKey;
    if (this.stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }
    const requestBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
    const headers: Record<string, string> = req.prefix ? { "x-session-id": req.prefix.cacheKey } : {};
    const reqOpts = signal ? { headers, signal } : { headers };

    const base = {
      n,
      purpose: req.purpose,
      cacheKey: req.prefix?.cacheKey ?? "",
      effort: req.effort,
      maxTokens: req.maxTokens,
      taskText: req.taskText,
      startedAt,
      requestBytes,
    };

    let text = "";
    let ttftMs: number | null = null;
    let result: SavantCallResult;
    try {
      if (requestBytes > MAX_REQUEST_BYTES) {
        throw new PayloadTooLargeError(
          "Savant request is " + (requestBytes / MiB).toFixed(1) + " MiB (limit 22 MiB) — lower --budget",
        );
      }
      const estTokens = (req.prefix?.estTokens ?? 0) + estimateTokens(req.taskText) + SYSTEM_EST;
      let tries429 = 0;
      let tries5xx = 0;
      for (;;) {
        const acquiring = this.limiter.acquire(estTokens, (ms) =>
          this.opts.onLog?.("info", "waiting for SubQ rate limit, ~" + Math.ceil(ms / 1000) + " s"),
        );
        let release: () => void;
        try {
          release = await raceCancel(acquiring, signal);
        } catch (e) {
          void acquiring.then((r) => r()); // cancelled while waiting: give the slot back once it arrives
          throw e;
        }
        const attemptStart = this.now();
        text = "";
        ttftMs = null;
        let rawUsage: Record<string, unknown> | null = null;
        try {
          if (this.stream) {
            const s = (await this.client.chat.completions.create(body as never, reqOpts)) as unknown as AsyncIterable<
              Record<string, unknown>
            >;
            for await (const chunk of s) {
              const choices = Array.isArray(chunk.choices) ? (chunk.choices as Record<string, unknown>[]) : [];
              const delta = obj(choices[0]?.delta);
              if (delta) {
                const c = delta.content;
                if (ttftMs === null && (hasText(c) || hasText(delta.reasoning_content) || hasText(delta.reasoning))) {
                  ttftMs = this.now() - attemptStart;
                }
                if (typeof c === "string") text += c;
              }
              const u = obj(chunk.usage);
              if (u) rawUsage = u;
            }
          } else {
            const resp = (await this.client.chat.completions.create(body as never, reqOpts)) as unknown as Record<
              string,
              unknown
            >;
            const choices = Array.isArray(resp.choices) ? (resp.choices as Record<string, unknown>[]) : [];
            const content = obj(choices[0]?.message)?.content;
            text = typeof content === "string" ? content : "";
            rawUsage = obj(resp.usage) ?? null;
          }
        } catch (err) {
          release();
          const status = err instanceof OpenAI.APIError ? err.status : undefined;
          const aborted = err instanceof OpenAI.APIUserAbortError || signal?.aborted === true;
          if (!aborted && status === 429 && ++tries429 < MAX_429_TRIES) {
            const fromHeader = retryAfterMs(err as InstanceType<typeof OpenAI.APIError>, this.now());
            const wait = fromHeader ?? (BACKOFF_MS[tries429 - 1] ?? 40_000) + this.random() * 1000;
            this.opts.onLog?.(
              "warn",
              "SubQ rate limited (429), retrying in " + (wait / 1000).toFixed(1) + " s (try " + (tries429 + 1) + "/" + MAX_429_TRIES + ")",
            );
            await raceCancel(this.sleep(wait), signal);
            continue;
          }
          const retryable5xx =
            !aborted &&
            ((status !== undefined && status >= 500) || err instanceof OpenAI.APIConnectionError || (err instanceof OpenAI.APIError && status === undefined));
          if (retryable5xx && ++tries5xx < MAX_5XX_TRIES) {
            const wait = (BACKOFF_MS[tries5xx - 1] ?? 40_000) + this.random() * 1000;
            this.opts.onLog?.(
              "warn",
              "SubQ error (" + errMessage(err) + "), retrying in " + (wait / 1000).toFixed(1) + " s (try " + (tries5xx + 1) + "/" + MAX_5XX_TRIES + ")",
            );
            await raceCancel(this.sleep(wait), signal);
            continue;
          }
          throw err;
        }
        release();

        const usage = mapUsage(rawUsage);
        if (!usage) this.opts.onLog?.("warn", "SubQ returned no usage for call " + n + " (" + req.purpose + ")");
        const record: SavantCallRecord = {
          ...base,
          responseText: text,
          usage,
          costUsd: savantCost(usage, this.cfg.prices.savant, { reasoningSeparate: this.opts.reasoningSeparate }),
          ttftMs,
          durationMs: this.now() - startedAtMs,
        };
        if (req.prefix) this.prefixCallsDone++;
        result = { text, record, warm, rawUsage };
        break;
      }
    } catch (err) {
      const cancelled = signal?.aborted === true || err instanceof RunCancelledError;
      const record: SavantCallRecord = {
        ...base,
        responseText: text,
        usage: null,
        costUsd: 0,
        ttftMs,
        durationMs: this.now() - startedAtMs,
        error: cancelled ? "run cancelled" : errMessage(err),
      };
      await this.opts.onRecord?.(record);
      if (cancelled) throw err instanceof RunCancelledError ? err : new RunCancelledError();
      if (err instanceof PayloadTooLargeError) throw err;
      const status = err instanceof OpenAI.APIError ? err.status : undefined;
      throw new SavantError("Savant call " + n + " (" + req.purpose + ") failed: " + errMessage(err), status);
    }
    await this.opts.onRecord?.(result.record);
    return result;
  }
}
