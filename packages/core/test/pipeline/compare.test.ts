import { describe, expect, test } from "bun:test";
import type { OracleResult } from "@submigrate/schemas";
import { compareResults, deepCompare, MAX_DIFF_ENTRIES, numbersEqual } from "../../src/pipeline/compare";

const ok = (value?: unknown): OracleResult => ({ id: "v", ok: true, ...(value === undefined ? {} : { value }) });
const err = (errorCategory?: string, errorMessage?: string): OracleResult => ({
  id: "v",
  ok: false,
  ...(errorCategory === undefined ? {} : { errorCategory }),
  ...(errorMessage === undefined ? {} : { errorMessage }),
});
const cmp = (a: unknown, b: unknown) => compareResults(ok(a), ok(b));

describe("compareResults: values", () => {
  test("object key order does not matter, at any depth", () => {
    expect(cmp({ a: 1, b: { x: 1, y: 2 } }, { b: { y: 2, x: 1 }, a: 1 })).toEqual({ equal: true, diff: [] });
  });

  test("array order matters", () => {
    const c = cmp([1, 2], [2, 1]);
    expect(c.equal).toBe(false);
    expect(c.diff).toEqual(["$[0]: source=1 target=2", "$[1]: source=2 target=1"]);
  });

  test("1 equals 1.0 (the same number once JSON has parsed it)", () => {
    expect(cmp(JSON.parse("1"), JSON.parse("1.0")).equal).toBe(true);
    expect(cmp({ n: [1] }, JSON.parse('{"n":[1.0]}')).equal).toBe(true);
  });

  test("floats are equal within 1e-9 relative tolerance, not beyond", () => {
    expect(cmp(0.1 + 0.2, 0.3).equal).toBe(true);
    expect(cmp(1, 1 + 5e-10).equal).toBe(true);
    expect(cmp(1, 1 + 1e-8).equal).toBe(false);
    expect(cmp(1e12, 1e12 + 0.5).equal).toBe(true); // 1000 of slack at this size
    expect(cmp(1e12, 1e12 + 5000.5).equal).toBe(false);
    expect(cmp(0, 1e-12).equal).toBe(true); // absolute floor of 1e-9 near zero
    expect(cmp(0, 1e-6).equal).toBe(false);
  });

  test("two integers must be exactly equal", () => {
    expect(cmp(3, 4).equal).toBe(false);
    expect(cmp(2 ** 53, 2 ** 53 + 2).equal).toBe(false);
    expect(numbersEqual(5, 5)).toBe(true);
  });

  test("NaN equals NaN and nothing else", () => {
    expect(numbersEqual(NaN, NaN)).toBe(true);
    expect(numbersEqual(NaN, 1.5)).toBe(false);
  });

  test("strings are compared exactly", () => {
    expect(cmp("abc", "abc").equal).toBe(true);
    expect(cmp("abc", "ABC").equal).toBe(false);
    expect(cmp("abc", "abc ").equal).toBe(false);
    expect(cmp("1", 1).equal).toBe(false);
  });

  test("booleans and kinds: true is not 1, null is not 0, [] is not {}", () => {
    expect(cmp(true, true).equal).toBe(true);
    expect(cmp(true, 1).equal).toBe(false);
    expect(cmp(null, 0).equal).toBe(false);
    expect(cmp([], {}).equal).toBe(false);
    expect(cmp([], {}).diff).toEqual(["$: source=[] target={}"]);
  });

  test("a missing value counts as null", () => {
    expect(compareResults(ok(), ok(null)).equal).toBe(true);
    expect(compareResults(ok(null), ok()).equal).toBe(true);
    expect(compareResults(ok(), ok()).equal).toBe(true);
    expect(compareResults(ok(), ok(0)).equal).toBe(false);
  });
});

describe("compareResults: ok vs error", () => {
  test("one side ok and the other an error is a mismatch that names both", () => {
    const c = compareResults(ok(1), err("parse", "bad token"));
    expect(c.equal).toBe(false);
    expect(c.diff).toHaveLength(1);
    expect(c.diff[0]).toContain("source=ok 1");
    expect(c.diff[0]).toContain("target=error parse");
    expect(c.diff[0]).toContain("bad token");
    const back = compareResults(err("parse"), ok({ a: 1 }));
    expect(back.diff[0]).toBe('$: source=error parse target=ok {"a":1}');
  });

  test("ok vs error stays a mismatch even with looseErrors", () => {
    expect(compareResults(ok(1), err("x"), { looseErrors: true }).equal).toBe(false);
  });

  test("two errors with the same category match, whatever the message", () => {
    expect(compareResults(err("parse", "a"), err("parse", "totally different")).equal).toBe(true);
    expect(compareResults(err(), err()).equal).toBe(true);
  });

  test("two errors with different categories do not match, unless looseErrors", () => {
    const c = compareResults(err("parse"), err("type"));
    expect(c.equal).toBe(false);
    expect(c.diff).toEqual(['$.errorCategory: source="parse" target="type"']);
    expect(compareResults(err("parse"), err("type"), { looseErrors: true })).toEqual({ equal: true, diff: [] });
    expect(compareResults(err("parse"), err(), { looseErrors: true }).equal).toBe(true);
    expect(compareResults(err("parse"), err()).equal).toBe(false);
  });
});

describe("compareResults: diff paths", () => {
  test("nested objects and arrays get JSON paths", () => {
    const c = cmp({ a: { b: [1, { c: "x" }] } }, { a: { b: [1, { c: "y" }] } });
    expect(c.diff).toEqual(['$.a.b[1].c: source="x" target="y"']);
  });

  test("a key on one side only shows (missing)", () => {
    const c = cmp({ a: 1, b: 2 }, { a: 1, c: 3 });
    expect(c.equal).toBe(false);
    expect(c.diff).toEqual(["$.b: source=2 target=(missing)", "$.c: source=(missing) target=3"]);
  });

  test("keys that are not identifiers use bracket form", () => {
    expect(cmp({ "a-b": 1 }, { "a-b": 2 }).diff).toEqual(['$["a-b"]: source=1 target=2']);
    expect(cmp({ "a b": 1 }, {}).diff).toEqual(['$["a b"]: source=1 target=(missing)']);
  });

  test("a length difference is reported, and the shared prefix is still compared", () => {
    const c = cmp([1, 2], [1, 9, 3]);
    expect(c.equal).toBe(false);
    expect(c.diff).toEqual(["$.length: source=2 target=3", "$[1]: source=2 target=9"]);
    expect(cmp({ xs: [1] }, { xs: [] }).diff).toEqual(["$.xs.length: source=1 target=0"]);
  });

  test("long values are cut at 200 characters", () => {
    const c = cmp("a".repeat(500), "b");
    expect(c.diff[0]!.length).toBeLessThan(300);
    expect(c.diff[0]).toContain("…");
  });

  test("the diff is capped at " + MAX_DIFF_ENTRIES + " entries", () => {
    const a = Array.from({ length: 100 }, (_, i) => i);
    const b = a.map((n) => n + 1000);
    const c = cmp(a, b);
    expect(c.equal).toBe(false);
    expect(c.diff).toHaveLength(MAX_DIFF_ENTRIES);
    expect(c.diff[0]).toBe("$[0]: source=0 target=1000");
    // objects too
    const o1 = Object.fromEntries(a.map((n) => ["k" + n, n]));
    const o2 = Object.fromEntries(a.map((n) => ["k" + n, n + 1000]));
    expect(cmp(o1, o2).diff).toHaveLength(MAX_DIFF_ENTRIES);
    // missing keys and the length line count towards the cap as well
    expect(cmp(o1, {}).diff).toHaveLength(MAX_DIFF_ENTRIES);
    expect(cmp(a, []).diff).toHaveLength(1);
  });

  test("deepCompare adds to a shared diff and respects the cap across calls", () => {
    const diff: string[] = [];
    for (let i = 0; i < 30; i++) deepCompare(i, -1, "$.p" + i, diff);
    expect(diff).toHaveLength(MAX_DIFF_ENTRIES);
    expect(diff[0]).toBe("$.p0: source=0 target=-1");
  });
});
