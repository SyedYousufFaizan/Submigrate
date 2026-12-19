import { afterAll, expect, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config";
import { ClaudeWorker } from "../src/providers/workers/claude";
import { OpenAICompatWorker } from "../src/providers/workers/openai";
import { createWorkerToolbox, NOT_ALLOWED_MESSAGE, READ_LIMIT_BYTES, workerToolDefs, workerTranscriptPath } from "../src/providers/workers/tools";
import { fakeSavant, makeRun, tmpDir } from "./pipeline/helpers";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await fs.promises.rm(d, { recursive: true, force: true });
});
async function setup(limits = {}) {
  const base = await tmpDir("tools-");
  dirs.push(base);
  const run = await makeRun(base, limits);
  const savant = fakeSavant(["Add never overflows in Python (util.py:2)."]);
  const box = createWorkerToolbox({ run, moduleId: "add", workerId: "add#1", allowedWritePaths: ["demo/add.go"], savant });
  return { base, run, savant, box };
}
const call = (box: ReturnType<typeof createWorkerToolbox>, name: string, input: unknown) => box.onTool(name, input);

test("tool definitions: strict-compatible schemas, zod-validated inputs", () => {
  const tools = workerToolDefs();
  expect(tools.map((t) => t.name)).toEqual(["read_file", "write_file", "list_files", "query_global_oracle"]);
  for (const t of tools) {
    const s = t.inputSchema as { type: string; properties: Record<string, unknown>; required: string[]; additionalProperties: boolean };
    expect(s.type).toBe("object");
    expect(s.additionalProperties).toBe(false);
    expect(s.required.sort()).toEqual(Object.keys(s.properties).sort());
  }
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  expect(byName.read_file!.parse({ path: "a.go" })).toEqual({ ok: true, value: { path: "a.go" } });
  expect(byName.read_file!.parse({ path: "" }).ok).toBe(false);
  expect(byName.read_file!.parse({ path: "a", extra: 1 }).ok).toBe(false);
  expect(byName.write_file!.parse({ path: "a" }).ok).toBe(false);
  expect(byName.write_file!.parse({ path: "a", content: 5 }).ok).toBe(false);
  expect(byName.list_files!.parse({ dir: "." }).ok).toBe(true);
  expect(byName.query_global_oracle!.parse({ question: "  " }).ok).toBe(false);
  expect(byName.query_global_oracle!.parse({ question: "why?" })).toEqual({ ok: true, value: { question: "why?" } });
});

test("read_file: workspace, source/ prefix, 60 KB cap, errors", async () => {
  const { run, box } = await setup();
  expect((await call(box, "read_file", { path: "demo/add.go" })).content).toContain("func Add(a, b int) int");
  expect((await call(box, "read_file", { path: "./demo/add.go" })).isError).toBeUndefined();
  expect((await call(box, "read_file", { path: "source/lib/util.py" })).content).toBe("def add(a, b):\n    return a + b\n");
  expect(await call(box, "read_file", { path: "demo/nope.go" })).toEqual({ content: "no such file: demo/nope.go", isError: true });
  expect((await call(box, "read_file", { path: "demo" })).content).toContain("is a directory");

  await fs.promises.writeFile(run.path("workspace", "big.txt"), "a".repeat(READ_LIMIT_BYTES + 500));
  const big = await call(box, "read_file", { path: "big.txt" });
  expect(big.content.startsWith("a".repeat(READ_LIMIT_BYTES))).toBe(true);
  expect(big.content).toContain("[truncated: file is " + (READ_LIMIT_BYTES + 500) + " bytes");
});

test("paths are safe: traversal, absolute, .git, and symlinks out of the root are refused", async () => {
  const { base, run, box } = await setup();
  for (const p of ["../run.json", "demo/../../run.json", "/etc/passwd", "~/x", "a\\b", "source/../../secret", "source/.git/config"]) {
    const r = await call(box, "read_file", { path: p });
    expect(r.isError).toBe(true);
  }
  await fs.promises.writeFile(path.join(base, "secret.txt"), "TOP SECRET");
  await fs.promises.symlink(path.join(base, "secret.txt"), run.path("workspace", "link.txt"));
  const r = await call(box, "read_file", { path: "link.txt" });
  expect(r.isError).toBe(true);
  expect(r.content).toContain("symlink");
  expect(r.content).not.toContain("TOP SECRET");
  await fs.promises.symlink(base, run.path("workspace", "outdir"));
  expect((await call(box, "list_files", { dir: "outdir" })).isError).toBe(true);
});

test("write_file: allowlist only, whole files, files_written event", async () => {
  const { run, box } = await setup();
  const ok = await call(box, "write_file", { path: "demo/add.go", content: "package demo\n\nfunc Add(a, b int) int { return a + b }" });
  expect(ok.isError).toBeUndefined();
  expect(ok.content).toContain("wrote demo/add.go");
  expect(await fs.promises.readFile(run.path("workspace", "demo", "add.go"), "utf8")).toBe("package demo\n\nfunc Add(a, b int) int { return a + b }\n");
  expect(box.written()).toEqual(["demo/add.go"]);
  // "./" prefix is the same file
  expect((await call(box, "write_file", { path: "./demo/add.go", content: "package demo\n" })).isError).toBeUndefined();

  for (const p of ["demo/add_test.go", "go.mod", "demo/types.go", "demo/base.go", "../x.go", "source/lib/util.py", "demo/sub/../add_test.go"]) {
    const r = await call(box, "write_file", { path: p, content: "x" });
    expect(r.isError).toBe(true);
  }
  const denied = await call(box, "write_file", { path: "demo/add_test.go", content: "x" });
  expect(denied.content).toContain(NOT_ALLOWED_MESSAGE);
  expect(denied.content).toContain("You may write: demo/add.go");
  expect(await fs.promises.readFile(run.path("workspace", "demo", "add_test.go"), "utf8")).toContain("TestAddBasic"); // untouched
  expect((await call(box, "write_file", { path: "demo/add.go", content: "  \n" })).isError).toBe(true);

  const evs = (await run.events.readAll()).filter((e) => e.type === "files_written");
  expect(evs.length).toBe(2);
  expect(evs[0]!.payload).toEqual({ by: "worker", moduleId: "add", paths: ["demo/add.go"] });
});

test("list_files: workspace and source/, skips .git, sorted", async () => {
  const { run, box } = await setup();
  await fs.promises.mkdir(run.path("workspace", ".git"), { recursive: true });
  await fs.promises.writeFile(run.path("workspace", ".git", "HEAD"), "ref");
  const root = await call(box, "list_files", { dir: "." });
  expect(root.content.split("\n")).toEqual(["demo/add.go", "demo/add_test.go"]);
  expect((await call(box, "list_files", { dir: "demo" })).content.split("\n")).toEqual(["demo/add.go", "demo/add_test.go"]);
  expect((await call(box, "list_files", { dir: "source" })).content).toBe("source/lib/util.py");
  expect((await call(box, "list_files", { dir: "nope" })).content).toContain("no files");
});

test("query_global_oracle: answers, counts per attempt, then refuses", async () => {
  const { run, savant, box } = await setup({ maxOracleCallsPerWorker: 2 });
  const a = await call(box, "query_global_oracle", { question: "Does add overflow?" });
  expect(a).toEqual({ content: "Add never overflows in Python (util.py:2)." });
  expect(savant.calls[0]!.purpose).toBe("oracle");
  await call(box, "query_global_oracle", { question: "Second question" });
  const third = await call(box, "query_global_oracle", { question: "Third question" });
  expect(third.isError).toBe(true);
  expect(third.content).toContain("2 questions per worker attempt");
  const types = (await run.events.readAll()).map((e) => e.type);
  expect(types.filter((t) => t === "oracle_query").length).toBe(2);
  expect(types.filter((t) => t === "oracle_answer").length).toBe(2);
});

// ───────────── tool loops with a fake fetch ─────────────

function bodies() {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    fetch: (responses: (() => Response)[]) =>
      (async (_i: unknown, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body ?? "{}")));
        const next = responses.shift();
        if (!next) throw new Error("no more fake responses");
        return next();
      }) as typeof fetch,
  };
}
function oaJson(message: Record<string, unknown>, finish: string): () => Response {
  return () =>
    new Response(
      JSON.stringify({
        id: "x", object: "chat.completion", created: 1, model: "subq-savant-1.4",
        choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
}
const oaTool = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

async function transcript(run: Awaited<ReturnType<typeof makeRun>>) {
  const text = await fs.promises.readFile(workerTranscriptPath(run, "add"), "utf8");
  return text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("OpenAI-compatible loop: write_file then query_global_oracle, transcript written", async () => {
  const { run, savant, box } = await setup();
  const b = bodies();
  const fetch = b.fetch([
    oaJson({ content: null, tool_calls: [oaTool("t1", "write_file", { path: "demo/add.go", content: "package demo\n\nfunc Add(a, b int) int { return a + b }\n" }), oaTool("t2", "write_file", { path: "go.mod", content: "module x" })] }, "tool_calls"),
    oaJson({ content: null, tool_calls: [oaTool("t3", "query_global_oracle", { question: "Does Add overflow in the original?" })] }, "tool_calls"),
    oaJson({ content: "DONE: implemented Add." }, "stop"),
  ]);
  const cfg = loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBMIGRATE_WORKER: "savant-low" });
  const worker = new OpenAICompatWorker(cfg, { fetch });
  const conv = worker.startConversation("SYS", box.tools);
  const r = await worker.send(conv, "work order text", { maxTurns: 16, onTool: box.onTool, onMessage: box.onMessage });
  expect(r.finalText).toBe("DONE: implemented Add.");
  expect(r.turns).toBe(3);

  expect(await fs.promises.readFile(run.path("workspace", "demo", "add.go"), "utf8")).toContain("return a + b");
  await expect(fs.promises.access(run.path("workspace", "go.mod"))).rejects.toThrow(); // not on the allowlist
  const toolMsgs = (b.calls[1]!.messages as { role: string; content: string }[]).filter((m) => m.role === "tool");
  expect(toolMsgs[0]!.content).toContain("wrote demo/add.go");
  expect(toolMsgs[1]!.content).toContain("ERROR");
  expect(toolMsgs[1]!.content).toContain(NOT_ALLOWED_MESSAGE);
  expect((b.calls[2]!.messages as { role: string; content: string }[]).at(-1)!.content).toBe("Add never overflows in Python (util.py:2).");
  expect(savant.calls.length).toBe(1);

  const evs = await run.events.readAll();
  expect(evs.filter((e) => e.type === "files_written").length).toBe(1);
  expect(evs.filter((e) => e.type === "oracle_query").length).toBe(1);
  expect(evs.filter((e) => e.type === "oracle_answer").length).toBe(1);

  await box.note({ kind: "turn", text: "end" });
  const lines = await transcript(run);
  expect(lines.filter((l) => l.kind === "tool").map((l) => l.name)).toEqual(["write_file", "write_file", "query_global_oracle"]);
  expect(lines.filter((l) => l.kind === "message").length).toBe(7); // user, assistant, 2 tool results, assistant, tool result, final assistant
  expect(lines.at(-1)).toMatchObject({ kind: "turn", text: "end" });
});

function sse(events: [string, Record<string, unknown>][]): () => Response {
  return () =>
    new Response(events.map(([e, d]) => "event: " + e + "\ndata: " + JSON.stringify(d) + "\n\n").join(""), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
}
const msgStart = (id: string): [string, Record<string, unknown>] => [
  "message_start",
  { type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 1 } } },
];
function toolUseTurn(id: string, uses: { id: string; name: string; input: unknown }[]): () => Response {
  const evs: [string, Record<string, unknown>][] = [msgStart(id)];
  uses.forEach((u, i) => {
    evs.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: u.id, name: u.name, input: {} } }]);
    evs.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(u.input) } }]);
    evs.push(["content_block_stop", { type: "content_block_stop", index: i }]);
  });
  evs.push(["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 30 } }]);
  evs.push(["message_stop", { type: "message_stop" }]);
  return sse(evs);
}

test("Claude loop: write_file then query_global_oracle in one tool-using conversation", async () => {
  const { run, savant, box } = await setup();
  const b = bodies();
  const fetch = b.fetch([
    toolUseTurn("m1", [{ id: "tu1", name: "write_file", input: { path: "demo/add.go", content: "package demo\n\nfunc Add(a, b int) int { return a + b }\n" } }]),
    toolUseTurn("m2", [{ id: "tu2", name: "query_global_oracle", input: { question: "Does Add overflow in the original?" } }]),
    sse([
      msgStart("m3"),
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "DONE: ok" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]),
  ]);
  const cfg = loadConfig({ ANTHROPIC_API_KEY: "test-key-not-real", SUBQ_API_KEY: "x" });
  const worker = new ClaudeWorker(cfg, { client: new Anthropic({ apiKey: "test-key-not-real", fetch, maxRetries: 0 }) });
  const conv = worker.startConversation("SYS", box.tools);
  const r = await worker.send(conv, "work order text", { maxTurns: 16, onTool: box.onTool, onMessage: box.onMessage });
  expect(r.finalText).toBe("DONE: ok");
  expect(r.turns).toBe(3);

  const sent = b.calls[0]!.tools as { name: string; strict: boolean; input_schema: { additionalProperties: boolean } }[];
  expect(sent.map((t) => t.name)).toEqual(["read_file", "write_file", "list_files", "query_global_oracle"]);
  expect(sent.every((t) => t.strict && t.input_schema.additionalProperties === false)).toBe(true);
  expect(await fs.promises.readFile(run.path("workspace", "demo", "add.go"), "utf8")).toContain("return a + b");
  const results = (b.calls[2]!.messages as { role: string; content: { type: string; content: string }[] }[]).at(-1)!;
  expect(results.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "tu2", content: "Add never overflows in Python (util.py:2)." });
  expect(savant.calls.length).toBe(1);

  await box.note({ kind: "turn", text: "end" }); // waits for pending transcript writes
  const lines = await transcript(run);
  expect(lines.filter((l) => l.kind === "tool").map((l) => l.name)).toEqual(["write_file", "query_global_oracle"]);
  // user, then (assistant, tool results) twice, then the final assistant
  expect(lines.filter((l) => l.kind === "message").length).toBe(6);
});
