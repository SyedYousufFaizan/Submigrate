import { expect, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { loadConfig } from "../src/config";
import { ClaudeWorker } from "../src/providers/workers/claude";
import { OpenAICompatWorker } from "../src/providers/workers/openai";
import type { ToolDef } from "../src/providers/workers/types";

const echoTool: ToolDef = {
  name: "write_file",
  description: "Write a file",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
    additionalProperties: false,
  },
  parse: (input) => {
    const i = input as { path?: unknown; content?: unknown } | null;
    return typeof i?.path === "string" && typeof i?.content === "string"
      ? { ok: true, value: { path: i.path, content: i.content } }
      : { ok: false, error: "path and content must be strings" };
  },
};

function bodies(): { calls: Record<string, unknown>[]; fetch: (responses: (() => Response)[]) => typeof fetch } {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    fetch: (responses) =>
      (async (_input: unknown, init?: RequestInit) => {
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
        id: "x",
        object: "chat.completion",
        created: 1,
        model: "subq-savant-1.4",
        choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
}

test("savant-low worker: tool loop, low effort, no temperature, conversation continues", async () => {
  const cfg = loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBMIGRATE_WORKER: "savant-low" });
  const b = bodies();
  const fetch = b.fetch([
    oaJson({ content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "write_file", arguments: '{"path":"a.go","content":"package a"}' } }, { id: "t2", type: "function", function: { name: "write_file", arguments: '{"path":1}' } }] }, "tool_calls"),
    oaJson({ content: "done" }, "stop"),
    oaJson({ content: "fixed" }, "stop"),
  ]);
  const w = new OpenAICompatWorker(cfg, { fetch });
  expect(w.label).toBe("savant-low");
  const conv = w.startConversation("SYS", [echoTool]);
  const ran: unknown[] = [];
  const r = await w.send(conv, "do it", { maxTurns: 5, onTool: async (_n, input) => (ran.push(input), { content: "ok" }) });
  expect(r.finalText).toBe("done");
  expect(r.turns).toBe(2);
  expect(r.usage).toEqual({ input: 200, output: 20 });
  expect(ran).toEqual([{ path: "a.go", content: "package a" }]); // invalid input never ran
  const first = b.calls[0]!;
  expect(first.reasoning_effort).toBe("low");
  expect("temperature" in first).toBe(false);
  expect((first.messages as { role: string; content?: unknown }[])[0]).toEqual({ role: "system", content: "SYS" });
  const second = b.calls[1]!.messages as { role: string; content: string }[];
  const toolMsgs = second.filter((m) => m.role === "tool");
  expect(toolMsgs.length).toBe(2);
  expect(toolMsgs[1]!.content).toContain("ERROR");
  // fix turn continues the same conversation
  const r2 = await w.send(conv, "fix it", { maxTurns: 5, onTool: async () => ({ content: "ok" }) });
  expect(r2.finalText).toBe("fixed");
  expect((b.calls[2]!.messages as unknown[]).length).toBe(1 + 6); // system + user, assistant, tool, tool, assistant, user
});

function sse(events: [string, Record<string, unknown>][]): () => Response {
  return () =>
    new Response(events.map(([e, d]) => "event: " + e + "\ndata: " + JSON.stringify(d) + "\n\n").join(""), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
}

const msgStart = (id: string) =>
  ["message_start", { type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 50, output_tokens: 1 } } }] as [string, Record<string, unknown>];

test("claude worker: streaming manual loop, strict + eager tools, fallbacks, one user message with all results", async () => {
  const cfg = loadConfig({ ANTHROPIC_API_KEY: "test-key-not-real", SUBQ_API_KEY: "x" });
  const b = bodies();
  const fetch = b.fetch([
    sse([
      msgStart("m1"),
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu1", name: "write_file", input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":"a.go","content":"package a"}' } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu2", name: "nope", input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } }],
      ["content_block_stop", { type: "content_block_stop", index: 1 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 30 } }],
      ["message_stop", { type: "message_stop" }],
    ]),
    sse([
      msgStart("m2"),
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "all done" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ]),
  ]);
  const client = new Anthropic({ apiKey: "test-key-not-real", fetch, maxRetries: 0 });
  const w = new ClaudeWorker(cfg, { client });
  expect(w.label).toBe("claude:claude-opus-5-5");
  const conv = w.startConversation("SYS", [echoTool]);
  const ran: unknown[] = [];
  const texts: string[] = [];
  const r = await w.send(conv, "do it", {
    maxTurns: 8,
    onTool: async (_n, input) => (ran.push(input), { content: "written" }),
    onText: (t) => void texts.push(t),
  });
  expect(r.finalText).toBe("all done");
  expect(r.stopReason).toBe("end_turn");
  expect(r.turns).toBe(2);
  expect(ran).toEqual([{ path: "a.go", content: "package a" }]);
  expect(texts.join("")).toBe("all done");
  expect(r.costUsd).not.toBeNull();

  const req = b.calls[0]!;
  expect(req.model).toBe("claude-opus-5-5");
  expect(req.max_tokens).toBe(64000);
  expect(req.thinking).toEqual({ type: "adaptive" });
  expect(req.output_config).toEqual({ effort: "high" });
  expect(req.fallbacks).toBe("default");
  expect(req.tool_choice).toEqual({ type: "auto" });
  expect("temperature" in req).toBe(false);
  const tool = (req.tools as Record<string, unknown>[])[0]!;
  expect(tool.strict).toBe(true);
  expect(tool.eager_input_streaming).toBe(true);

  const msgs2 = b.calls[1]!.messages as { role: string; content: unknown }[];
  expect(msgs2.length).toBe(3);
  const results = msgs2[2]!.content as { type: string; tool_use_id: string; is_error?: boolean }[];
  expect(results.map((x) => x.tool_use_id)).toEqual(["tu1", "tu2"]);
  expect(results[1]!.is_error).toBe(true);
  expect(conv.messages.length).toBe(4);
});
