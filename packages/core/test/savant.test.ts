import { expect, test } from "bun:test";
import type { SavantCallRecord } from "@submigrate/schemas";
import { loadConfig } from "../src/config";
import { SYSTEM_PROMPT } from "../src/llm/system-prompt";
import { mapUsage, PayloadTooLargeError, SavantClient, SavantError } from "../src/providers/savant";
import { keyPaths, ping, redactSecrets } from "../src/providers/ping";

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function fakeFetch(responses: (() => Response)[], calls: Captured[]): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    calls.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });
    const next = responses.shift();
    if (!next) throw new Error("no more fake responses");
    return next();
  }) as typeof fetch;
}

const USAGE = {
  prompt_tokens: 1200,
  completion_tokens: 40,
  total_tokens: 1240,
  prompt_tokens_details: { cached_tokens: 1000 },
  completion_tokens_details: { reasoning_tokens: 30 },
};

function chunk(delta: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return (
    "data: " +
    JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "subq-savant-1.4", choices: [{ index: 0, delta, finish_reason: null }], ...extra }) +
    "\n\n"
  );
}

function sse(): Response {
  const body =
    chunk({ role: "assistant", content: "" }) +
    chunk({ reasoning_content: "thinking…" }) +
    chunk({ content: "po" }) +
    chunk({ content: "ng" }) +
    "data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "subq-savant-1.4", choices: [], usage: USAGE }) + "\n\n" +
    "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function json(): Response {
  return new Response(
    JSON.stringify({
      id: "c2",
      object: "chat.completion",
      created: 1,
      model: "subq-savant-1.4",
      choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
      usage: USAGE,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function errResp(status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { message: "nope " + status, type: "error" } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const cfg = loadConfig({ SUBQ_API_KEY: "test-key-not-real" });
const prefix = { text: "=== ARCHIVE ===\nfile a\n=== END OF IMMUTABLE REPOSITORY ARCHIVE ===", estTokens: 20, cacheKey: "sm-abc123" };

test("streaming call: request shape, headers, usage, TTFT, record", async () => {
  const calls: Captured[] = [];
  const records: SavantCallRecord[] = [];
  const client = new SavantClient(cfg, { fetch: fakeFetch([sse], calls), onRecord: (r) => void records.push(r), startN: 7 });
  const r = await client.call({ purpose: "lift", prefix, taskText: "Do the lift.", effort: "high", maxTokens: 50_000 });

  expect(calls.length).toBe(1);
  const c = calls[0]!;
  expect(c.url.endsWith("/chat/completions")).toBe(true);
  expect(c.headers.get("x-session-id")).toBe("sm-abc123");
  expect(c.body.prompt_cache_key).toBe("sm-abc123");
  expect(c.body.reasoning_effort).toBe("high");
  expect(c.body.max_tokens).toBe(50_000);
  expect("temperature" in c.body).toBe(false);
  expect("tools" in c.body).toBe(false);
  expect(c.body.stream).toBe(true);
  expect(c.body.stream_options).toEqual({ include_usage: true });
  const msgs = c.body.messages as { role: string; content: string }[];
  expect(msgs[0]).toEqual({ role: "system", content: SYSTEM_PROMPT });
  expect(msgs[1]!.content.startsWith(prefix.text)).toBe(true);
  expect(msgs[1]!.content).toBe(prefix.text + "\n\n=== CURRENT TASK ===\nDo the lift.");

  expect(r.text).toBe("pong");
  expect(r.warm).toBe(false);
  expect(r.record.n).toBe(7);
  expect(r.record.usage).toEqual({ promptTokens: 1200, cachedTokens: 1000, completionTokens: 40, reasoningTokens: 30 });
  // (200 × 0.10 + 1000 × 0.01 + 40 × 0.50) / 1M
  expect(r.record.costUsd).toBeCloseTo((200 * 0.1 + 1000 * 0.01 + 40 * 0.5) / 1e6, 15);
  expect(r.record.ttftMs).not.toBeNull();
  expect(r.record.ttftMs!).toBeGreaterThanOrEqual(0);
  expect(r.record.taskText).toBe("Do the lift.");
  expect(r.record.cacheKey).toBe("sm-abc123");
  expect(r.record.requestBytes).toBeGreaterThan(prefix.text.length);
  expect(r.record.error).toBeUndefined();
  expect(records.length).toBe(1);
  expect(r.rawUsage).toEqual(USAGE);
});

test("second prefix call is warm; no-prefix call has no session header or cache key", async () => {
  const calls: Captured[] = [];
  const client = new SavantClient(cfg, { fetch: fakeFetch([sse, sse, sse], calls) });
  await client.call({ purpose: "lift", prefix, taskText: "a", effort: "high", maxTokens: 10 });
  const r2 = await client.call({ purpose: "red", prefix, taskText: "b", effort: "high", maxTokens: 10 });
  expect(r2.warm).toBe(true);
  expect(r2.record.n).toBe(2);
  const r3 = await client.call({ purpose: "ping", taskText: "Reply with exactly: pong", effort: "low", maxTokens: 2000 });
  expect(r3.warm).toBe(false);
  const c = calls[2]!;
  expect(c.headers.get("x-session-id")).toBeNull();
  expect("prompt_cache_key" in c.body).toBe(false);
  expect("temperature" in c.body).toBe(false);
  expect((c.body.messages as { content: string }[])[1]!.content).toBe("Reply with exactly: pong");
});

test("non-streaming mode maps usage and has no TTFT", async () => {
  const calls: Captured[] = [];
  const client = new SavantClient(cfg, { fetch: fakeFetch([json], calls), stream: false });
  const r = await client.call({ purpose: "ping", taskText: "x", effort: "low", maxTokens: 100 });
  expect("stream" in calls[0]!.body).toBe(false);
  expect(r.text).toBe("pong");
  expect(r.record.usage?.cachedTokens).toBe(1000);
  expect(r.record.ttftMs).toBeNull();
});

test("429 is retried using retry-after, then succeeds", async () => {
  const calls: Captured[] = [];
  const sleeps: number[] = [];
  const logs: string[] = [];
  const records: SavantCallRecord[] = [];
  const client = new SavantClient(cfg, {
    fetch: fakeFetch([() => errResp(429, { "retry-after": "2" }), () => errResp(429), sse], calls),
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0,
    onLog: (_l, m) => void logs.push(m),
    onRecord: (r) => void records.push(r),
  });
  const r = await client.call({ purpose: "oracle", prefix, taskText: "q", effort: "low", maxTokens: 100 });
  expect(r.text).toBe("pong");
  expect(calls.length).toBe(3);
  expect(sleeps).toEqual([2000, 10_000]);
  expect(logs.some((m) => m.includes("429"))).toBe(true);
  expect(records.length).toBe(1);
  expect(records[0]!.error).toBeUndefined();
});

test("400 is not retried: record has error, then SavantError is thrown", async () => {
  const calls: Captured[] = [];
  const records: SavantCallRecord[] = [];
  const client = new SavantClient(cfg, {
    fetch: fakeFetch([() => errResp(400)], calls),
    sleep: async () => {},
    onRecord: (r) => void records.push(r),
  });
  const err = await client.call({ purpose: "lift", prefix, taskText: "q", effort: "high", maxTokens: 100 }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(SavantError);
  expect((err as SavantError).status).toBe(400);
  expect(calls.length).toBe(1);
  expect(records.length).toBe(1);
  expect(records[0]!.error).toContain("400");
  expect(records[0]!.usage).toBeNull();
});

test("5xx is retried at most 3 times", async () => {
  const calls: Captured[] = [];
  const sleeps: number[] = [];
  const client = new SavantClient(cfg, {
    fetch: fakeFetch([() => errResp(503), () => errResp(502), () => errResp(500), sse], calls),
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0,
  });
  await expect(client.call({ purpose: "red", taskText: "q", effort: "high", maxTokens: 10 })).rejects.toBeInstanceOf(SavantError);
  expect(calls.length).toBe(3);
  expect(sleeps).toEqual([5000, 10_000]);
});

test("payload guard throws PayloadTooLargeError before sending", async () => {
  const calls: Captured[] = [];
  const records: SavantCallRecord[] = [];
  const client = new SavantClient(cfg, { fetch: fakeFetch([sse], calls), onRecord: (r) => void records.push(r) });
  const big = { text: "x".repeat(23 * 1024 * 1024), estTokens: 1, cacheKey: "k" };
  await expect(client.call({ purpose: "lift", prefix: big, taskText: "q", effort: "high", maxTokens: 10 })).rejects.toBeInstanceOf(
    PayloadTooLargeError,
  );
  expect(calls.length).toBe(0);
  expect(records[0]!.error).toContain("22 MiB");
});

test("mapUsage handles missing details and null", () => {
  expect(mapUsage(null)).toBeNull();
  expect(mapUsage({ prompt_tokens: 5, completion_tokens: 2 })).toEqual({ promptTokens: 5, cachedTokens: 0, completionTokens: 2, reasoningTokens: 0 });
});

test("ping: savant + savant-low worker, usageKeys flattened, errors redacted", async () => {
  const pcfg = loadConfig({ SUBQ_API_KEY: "sq-secretvalue-123456789", SUBMIGRATE_WORKER: "savant-low" });
  const fakeFetch2 = (async (_i: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    return body.stream ? sse() : json();
  }) as typeof globalThis.fetch;
  const r = await ping(pcfg, { fetch: fakeFetch2 });
  expect(r.savant.ok).toBe(true);
  if (r.savant.ok) {
    expect(r.savant.reply).toBe("pong");
    expect(r.savant.usageKeys).toContain("prompt_tokens_details.cached_tokens");
    expect(r.savant.usageKeys).toContain("completion_tokens_details.reasoning_tokens");
  }
  expect(r.worker).toEqual({ ok: true, label: "savant-low", reply: "pong", usage: { input: 1200, output: 40 } });

  const failing = (async () => new Response(JSON.stringify({ error: { message: "bad key sq-secretvalue-123456789" } }), { status: 401, headers: { "content-type": "application/json" } })) as unknown as typeof globalThis.fetch;
  const bad = await ping(pcfg, { fetch: failing });
  expect(bad.savant.ok).toBe(false);
  if (!bad.savant.ok) expect(bad.savant.error).not.toContain("sq-secretvalue-123456789");
  expect(redactSecrets("token sk-abcdefghijklmnop end")).toBe("token [redacted] end");
  expect(keyPaths({ a: 1, b: { c: 2 } })).toEqual(["a", "b.c"]);
});
