import { expect, test } from "bun:test";
import { z } from "zod";
import { extractJson, JsonExtractError, parseJsonWith, stripNulls } from "../../src/llm/json";

test("fenced JSON is read from the first json fence", () => {
  const text = 'Here you go:\n```json\n{"a": 1, "b": [true, null]}\n```\nThat is all. {"ignored": 1}';
  expect(extractJson(text)).toEqual({ a: 1, b: [true, null] });
});

test("bare JSON with prose around it is taken from the first { to the last }", () => {
  expect(extractJson('Sure! {"x": {"y": 2}} hope that helps')).toEqual({ x: { y: 2 } });
});

test("an invalid JSON fence falls back to the braces, and the error names the problem when both fail", () => {
  expect(extractJson('```json\nnot json\n```\nfinal: {"a": 1}')).toEqual({ a: 1 });
  let err: unknown;
  try {
    extractJson('```json\n{"a": 1,}\n```');
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(JsonExtractError);
  expect((err as Error).message).toContain("not valid JSON");
});

test("no JSON at all and empty answers give clear messages", () => {
  expect(() => extractJson("I cannot do that.")).toThrow("no JSON object found");
  expect(() => extractJson("   ")).toThrow("empty");
});

test("parseJsonWith validates with zod and returns readable errors", () => {
  const schema = z.object({ id: z.string(), n: z.number().optional(), items: z.array(z.object({ k: z.string() })) });
  const ok = parseJsonWith('{"id": "a", "n": null, "items": [{"k": "v"}]}', schema);
  expect(ok.ok).toBe(true); // null optional field is stripped
  const bad = parseJsonWith('{"id": 5, "items": [{}]}', schema);
  expect(bad.ok).toBe(false);
  if (!bad.ok) {
    expect(bad.errors.some((e) => e.startsWith("id:"))).toBe(true);
    expect(bad.errors.some((e) => e.startsWith("items.0.k:"))).toBe(true);
  }
});

test("stripNulls drops null keys but never touches test data under args", () => {
  const v = stripNulls({ a: null, b: { c: null, d: 1 }, vectors: [{ id: "v1", args: ["x", { k: null }, null] }] });
  expect(v).toEqual({ b: { d: 1 }, vectors: [{ id: "v1", args: ["x", { k: null }, null] }] });
});
