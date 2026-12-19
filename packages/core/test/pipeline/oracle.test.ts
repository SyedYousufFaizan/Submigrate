import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import { loadConfig } from "../../src/config";
import { askOracle, loadRunPrefix, OracleLimitError, ORACLE_MAX_TOKENS } from "../../src/pipeline/oracle";
import { SavantClient } from "../../src/providers/savant";
import { openSavantSession } from "../../src/pipeline/savant-session";
import { createRun, openRun } from "../../src/run";
import { CACHE_KEY, fakeSavant, makeRun, PREFIX_TEXT, tmpDir } from "./helpers";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await fs.promises.rm(d, { recursive: true, force: true });
});
async function setup(limits = {}) {
  const base = await tmpDir("oracle-");
  dirs.push(base);
  return makeRun(base, limits);
}

test("a worker question is a warm, low-effort call that reuses the packed prefix", async () => {
  const run = await setup();
  const savant = fakeSavant(["It rounds half up (util.py:40)."]);
  const a = await askOracle(run, savant, " Why does add round? ", { purpose: "oracle", workerId: "add#1" });
  expect(a.answer).toBe("It rounds half up (util.py:40).");
  expect(a.qid).toBe("q001");
  expect(a.usage?.cachedTokens).toBe(950);
  expect(a.costUsd).toBe(0.0002);

  const req = savant.calls[0]!;
  expect(req.purpose).toBe("oracle");
  expect(req.effort).toBe("low");
  expect(req.maxTokens).toBe(8000);
  expect(ORACLE_MAX_TOKENS).toBe(8000);
  expect(req.prefix).toEqual({ text: PREFIX_TEXT, estTokens: 1234, cacheKey: CACHE_KEY });
  expect(req.taskText.startsWith("TASK: ORACLE QUESTION\nA coder implementing module \"add\" (demo/add.go) in go asks:\nWhy does add round?\n")).toBe(true);

  const evs = await run.events.readAll();
  const q = evs.find((e) => e.type === "oracle_query")!;
  const ans = evs.find((e) => e.type === "oracle_answer")!;
  expect(q.payload).toEqual({ qid: "q001", asker: "worker", moduleId: "add", question: "Why does add round?" });
  expect(ans.payload).toEqual({ qid: "q001", answer: "It rounds half up (util.py:40).", promptTokens: 1000, cachedTokens: 950, costUsd: 0.0002, ttftMs: 120, durationMs: 800 });
  expect(q.seq).toBeLessThan(ans.seq);
});

test("works with the real SavantClient over a fake fetch (prompt_cache_key, effort, max_tokens)", async () => {
  const run = await setup();
  const bodies: Record<string, unknown>[] = [];
  const cfg = loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBQ_STREAM: "false" });
  const fetch = (async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(
      JSON.stringify({
        id: "x", object: "chat.completion", created: 1, model: "subq-savant-1.4",
        choices: [{ index: 0, message: { role: "assistant", content: "answer text" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 1900 } },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof globalThis.fetch;
  const records: unknown[] = [];
  const savant = new SavantClient(cfg, { fetch, onRecord: (r) => void records.push(r) });
  const a = await askOracle(run, savant, "What does add do?", { purpose: "oracle", moduleId: "add" });
  expect(a.answer).toBe("answer text");
  expect(a.usage).toEqual({ promptTokens: 2000, cachedTokens: 1900, completionTokens: 20, reasoningTokens: 0 });
  const body = bodies[0]!;
  expect(body.prompt_cache_key).toBe(CACHE_KEY);
  expect(body.reasoning_effort).toBe("low");
  expect(body.max_tokens).toBe(8000);
  expect("temperature" in body).toBe(false);
  expect(String((body.messages as { content: string }[])[1]!.content).startsWith(PREFIX_TEXT)).toBe(true);
  expect(records.length).toBe(1);
});

test("with a SavantSession: same call shape, and the call is recorded in calls/ and the totals", async () => {
  const run = await setup();
  run.cfg.subq.stream = false;
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(
      JSON.stringify({
        id: "x", object: "chat.completion", created: 1, model: "subq-savant-1.4",
        choices: [{ index: 0, message: { role: "assistant", content: "from session" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 1900 } },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof globalThis.fetch;
  const session = await openSavantSession(run, { fetch });
  const a = await askOracle(run, session, "What does add do?", { purpose: "oracle", moduleId: "add" });
  expect(a.answer).toBe("from session");
  expect(bodies[0]!.prompt_cache_key).toBe(CACHE_KEY);
  expect(bodies[0]!.reasoning_effort).toBe("low");
  expect(bodies[0]!.max_tokens).toBe(8000);
  expect(run.state.totals.savant.calls).toBe(1);
  expect(run.state.totals.savant.cachedTokens).toBe(1900);
  const files = await fs.promises.readdir(run.path("calls"));
  expect(files).toEqual(["001-oracle.json"]);
  const types = (await run.events.readAll()).map((e) => e.type);
  expect(types).toContain("savant_call");
  expect(types.indexOf("oracle_query")).toBeLessThan(types.indexOf("savant_call"));
  expect(types.indexOf("savant_call")).toBeLessThan(types.indexOf("oracle_answer"));
});

test("per-worker cap: 3 per worker attempt, a new attempt id starts fresh", async () => {
  const run = await setup({ maxOracleCallsPerWorker: 3, maxOracleCallsPerRun: 40 });
  const savant = fakeSavant();
  for (let i = 0; i < 3; i++) await askOracle(run, savant, "question " + i, { purpose: "oracle", workerId: "add#1" });
  await expect(askOracle(run, savant, "one too many", { purpose: "oracle", workerId: "add#1" })).rejects.toBeInstanceOf(OracleLimitError);
  expect(savant.calls.length).toBe(3);
  // another module's worker and the next attempt are unaffected
  await askOracle(run, savant, "other module", { purpose: "oracle", workerId: "base#1" });
  await askOracle(run, savant, "second attempt", { purpose: "oracle", workerId: "add#2" });
  expect(savant.calls.length).toBe(5);
  // a refused question emits no oracle_query
  const queries = (await run.events.readAll()).filter((e) => e.type === "oracle_query");
  expect(queries.length).toBe(5);
});

test("per-run cap counts worker questions only, and survives reopening the run", async () => {
  const run = await setup({ maxOracleCallsPerWorker: 10, maxOracleCallsPerRun: 4 });
  const savant = fakeSavant();
  await Promise.all([1, 2, 3].map((i) => askOracle(run, savant, "parallel " + i, { purpose: "oracle", workerId: "m" + i + "#1", moduleId: "add" })));
  await askOracle(run, savant, "a human may always ask", { purpose: "chat" });
  await askOracle(run, savant, "fourth worker question", { purpose: "oracle", workerId: "add#9" });
  await expect(askOracle(run, savant, "fifth", { purpose: "oracle", workerId: "add#10" })).rejects.toThrow(/4 worker questions per run/);
  await askOracle(run, savant, "chat is not capped", { purpose: "chat" });

  const reopened = await openRun(run.cfg, run.id);
  await expect(askOracle(reopened, savant, "after resume", { purpose: "oracle", workerId: "add#11" })).rejects.toBeInstanceOf(OracleLimitError);
  const chat = await askOracle(reopened, savant, "chat after resume", { purpose: "chat" });
  expect(chat.qid).toBe("q" + String(7).padStart(3, "0")); // ids continue after the 6 earlier questions
});

test("chat: asker user, purpose chat, last Q&A pairs go into the task", async () => {
  const run = await setup();
  const savant = fakeSavant((_r, n) => "answer " + n);
  await askOracle(run, savant, "first?", { purpose: "chat" });
  await askOracle(run, savant, "second?", { purpose: "chat" });
  await askOracle(run, savant, "third?", { purpose: "chat" });
  expect(savant.calls.map((c) => c.purpose)).toEqual(["chat", "chat", "chat"]);
  expect(savant.calls[0]!.taskText).not.toContain("Earlier questions");
  const third = savant.calls[2]!.taskText;
  expect(third.startsWith("TASK: CHAT\nA developer reviewing this migration asks:\nthird?\n")).toBe(true);
  expect(third).toContain("Q: first?\nA: answer 1\nQ: second?\nA: answer 2\n");
  const q = (await run.events.readAll()).filter((e) => e.type === "oracle_query");
  expect(q.every((e) => e.payload.asker === "user")).toBe(true);
});

test("errors: empty question, missing module, missing pack, failed call", async () => {
  const run = await setup();
  const savant = fakeSavant();
  await expect(askOracle(run, savant, "   ", { purpose: "chat" })).rejects.toThrow("empty");
  await expect(askOracle(run, savant, "who?", { purpose: "oracle" })).rejects.toThrow("moduleId");
  const failing = { call: async () => { throw new Error("boom"); } };
  await expect(askOracle(run, failing, "will fail", { purpose: "chat" })).rejects.toThrow("boom");
  const logs = (await run.events.readAll()).filter((e) => e.type === "log");
  expect(logs.some((e) => e.type === "log" && e.payload.message.includes("boom"))).toBe(true);

  const base = await tmpDir("oracle-nopack-");
  dirs.push(base);
  const repo = base + "/r";
  await fs.promises.mkdir(repo);
  const bare = await createRun(loadConfig({ SUBQ_API_KEY: "k", SUBMIGRATE_WORKER: "savant-low", SUBMIGRATE_RUNS_DIR: base + "/runs" }), { input: repo, to: "go" });
  await expect(loadRunPrefix(bare)).rejects.toThrow("pack");
});
