import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { SavantCallRecord } from "@submigrate/schemas";
import { loadConfig } from "../src/config";
import { SavantClient, SavantError } from "../src/providers/savant";
import { ClaudeWorker } from "../src/providers/workers/claude";
import { OpenAICompatWorker } from "../src/providers/workers/openai";
import { ToolchainRunner } from "../src/toolchain/runner";
import { isCancellation, raceCancel, RunCancelledError, throwIfCancelled } from "../src/util/cancel";
import { runCmd } from "../src/util/proc";

const abortAfter = (ms: number): AbortController => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), ms);
  return ac;
};

/** A fetch that never answers and rejects with an AbortError when its signal aborts, like a real fetch. */
const hangingFetch = (seen: { calls: number; aborted: boolean }): typeof fetch =>
  ((_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      seen.calls++;
      const s = init?.signal;
      const fail = (): void => {
        seen.aborted = true;
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      if (s?.aborted) return fail();
      s?.addEventListener("abort", fail, { once: true });
    })) as typeof fetch;

test("cancel helpers", async () => {
  expect(() => throwIfCancelled(undefined)).not.toThrow();
  const ac = new AbortController();
  expect(() => throwIfCancelled(ac.signal)).not.toThrow();
  ac.abort();
  expect(() => throwIfCancelled(ac.signal)).toThrow(RunCancelledError);
  const e = new RunCancelledError();
  expect(e.name).toBe("RunCancelledError");
  expect(e.message).toBe("run cancelled");
  expect(isCancellation(e)).toBe(true);
  expect(isCancellation(new Error("boom"))).toBe(false);
  expect(isCancellation(new Error("boom"), ac.signal)).toBe(true); // anything thrown after the abort counts
  await expect(raceCancel(new Promise(() => undefined), abortAfter(10).signal)).rejects.toBeInstanceOf(RunCancelledError);
  expect(await raceCancel(Promise.resolve(7), new AbortController().signal)).toBe(7);
});

// ── child processes ──
test("runCmd kills the whole process group when the signal aborts", async () => {
  // The child starts a grandchild that shares its stdout: "close" only fires once both are gone.
  const script = "require('child_process').spawn('bun', ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit' }); setTimeout(() => {}, 20000);";
  const t0 = Date.now();
  const r = await runCmd(["bun", "-e", script], { cwd: os.tmpdir(), timeoutMs: 30_000, signal: abortAfter(300).signal });
  expect(Date.now() - t0).toBeLessThan(10_000);
  expect(r.cancelled).toBe(true);
  expect(r.timedOut).toBe(false);
  expect(r.exitCode).not.toBe(0);
});

test("runCmd with an already aborted signal starts nothing", async () => {
  const ac = new AbortController();
  ac.abort();
  await expect(runCmd(["bun", "-e", "1"], { cwd: os.tmpdir(), timeoutMs: 5000, signal: ac.signal })).rejects.toBeInstanceOf(RunCancelledError);
});

test("runCmd without an abort leaves cancelled unset", async () => {
  const r = await runCmd(["bun", "-e", "console.log(1)"], { cwd: os.tmpdir(), timeoutMs: 10_000, signal: new AbortController().signal });
  expect(r.exitCode).toBe(0);
  expect(r.cancelled).toBeUndefined();
});

test("ToolchainRunner passes its signal to the commands it runs", async () => {
  const spec = {
    language: "toy",
    manifestFiles: {},
    setupCmds: [],
    buildCmd: 'bun -e "setTimeout(() => {}, 20000)"',
    testCmd: "bun -e 1",
    testParser: "exit-code" as const,
    stubBody: "",
    oracleFile: "o.js",
    oracleCmd: "bun o.js",
  };
  const limits = loadConfig({}).limits;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sm-cancel-"));
  try {
    const ws = path.join(base, "workspace");
    fs.mkdirSync(ws);
    const runner = new ToolchainRunner(spec, ws, { ...limits, buildTimeoutMs: 30_000 }, { signal: abortAfter(300).signal });
    const t0 = Date.now();
    const b = await runner.build();
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(b.ok).toBe(false);
    expect(b.exitCode).toBeNull(); // killed
    expect(b.timedOut).toBe(false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ── Savant ──
const cfg = loadConfig({ SUBQ_API_KEY: "test-key-not-real" });

test("Savant: aborting an in-flight call aborts the request, throws RunCancelledError and still writes a call record", async () => {
  const seen = { calls: 0, aborted: false };
  const records: SavantCallRecord[] = [];
  const client = new SavantClient(cfg, { fetch: hangingFetch(seen), onRecord: (r) => void records.push(r) });
  const t0 = Date.now();
  const p = client.call({ purpose: "lift", taskText: "x", effort: "low", maxTokens: 10, signal: abortAfter(50).signal });
  await expect(p).rejects.toBeInstanceOf(RunCancelledError);
  expect(Date.now() - t0).toBeLessThan(5000);
  expect(seen).toEqual({ calls: 1, aborted: true });
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ n: 1, purpose: "lift", error: "run cancelled", costUsd: 0, usage: null });
});

test("Savant: an already aborted signal makes no request and uses no record number", async () => {
  const seen = { calls: 0, aborted: false };
  const records: SavantCallRecord[] = [];
  const client = new SavantClient(cfg, { fetch: hangingFetch(seen), onRecord: (r) => void records.push(r) });
  const ac = new AbortController();
  ac.abort();
  await expect(client.call({ purpose: "lift", taskText: "x", effort: "low", maxTokens: 10, signal: ac.signal })).rejects.toBeInstanceOf(RunCancelledError);
  expect(seen.calls).toBe(0);
  expect(records).toHaveLength(0);
  expect(client.n).toBe(1);
});

test("Savant: a cancel during the wait before a retry stops at once (no second request)", async () => {
  let calls = 0;
  const fetch500 = (async () => {
    calls++;
    return new Response(JSON.stringify({ error: { message: "busy", type: "error" } }), { status: 500, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const client = new SavantClient(cfg, { fetch: fetch500, stream: false, sleep: () => new Promise(() => undefined), random: () => 0 });
  const p = client.call({ purpose: "lift", taskText: "x", effort: "low", maxTokens: 10, signal: abortAfter(50).signal });
  await expect(p).rejects.toBeInstanceOf(RunCancelledError);
  expect(calls).toBe(1);
});

test("Savant: without a signal, errors are still SavantErrors", async () => {
  const fetch400 = (async () =>
    new Response(JSON.stringify({ error: { message: "bad", type: "error" } }), { status: 400, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  const client = new SavantClient(cfg, { fetch: fetch400, stream: false });
  await expect(client.call({ purpose: "lift", taskText: "x", effort: "low", maxTokens: 10 })).rejects.toBeInstanceOf(SavantError);
});

// ── workers ──
test("OpenAI-compatible worker: aborting an in-flight turn throws RunCancelledError", async () => {
  const seen = { calls: 0, aborted: false };
  const w = new OpenAICompatWorker(loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBMIGRATE_WORKER: "savant-low" }), { fetch: hangingFetch(seen) });
  const conv = w.startConversation("SYS", []);
  const p = w.send(conv, "do it", { maxTurns: 3, onTool: async () => ({ content: "ok" }), signal: abortAfter(50).signal });
  await expect(p).rejects.toBeInstanceOf(RunCancelledError);
  expect(seen.aborted).toBe(true);
});

test("Claude worker: aborting an in-flight turn throws RunCancelledError and does not re-issue it", async () => {
  const seen = { calls: 0, aborted: false };
  const client = new Anthropic({ apiKey: "test-key-not-real", fetch: hangingFetch(seen), maxRetries: 0 });
  const w = new ClaudeWorker(loadConfig({ ANTHROPIC_API_KEY: "test-key-not-real", SUBQ_API_KEY: "x" }), { client });
  const conv = w.startConversation("SYS", []);
  const p = w.send(conv, "do it", { maxTurns: 3, onTool: async () => ({ content: "ok" }), signal: abortAfter(50).signal });
  await expect(p).rejects.toBeInstanceOf(RunCancelledError);
  expect(seen).toEqual({ calls: 1, aborted: true });
});
