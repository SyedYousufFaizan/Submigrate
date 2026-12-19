import { expect, test } from "bun:test";
import { computeWaves, DagError, findCycle, validateModules, waveOf } from "../../src/pipeline/dag";

const m = (id: string, dependsOn: string[] = [], extra: Record<string, string> = {}) => ({
  id,
  title: id,
  targetPath: id + ".go",
  testPath: id + "_test.go",
  testNamePrefix: "Test" + id,
  sourceFiles: [],
  dependsOn,
  publicSignatures: [],
  behavioralRules: [],
  edgeCasesFromHumanTests: [],
  gitHistoryHazards: [],
  untestedDarkBehaviors: [],
  ...extra,
});

test("waves follow dependencies and keep module order inside a wave", () => {
  const mods = [m("parser", ["lexer", "ast"]), m("lexer"), m("interp", ["parser", "functions"]), m("ast"), m("functions", ["ast"])];
  const waves = computeWaves(mods);
  expect(waves).toEqual([["lexer", "ast"], ["parser", "functions"], ["interp"]]);
  expect(waveOf(waves)).toEqual({ lexer: 0, ast: 0, parser: 1, functions: 1, interp: 2 });
});

test("a cycle is detected and named", () => {
  const mods = [m("a", ["b"]), m("b", ["c"]), m("c", ["a"]), m("d")];
  expect(findCycle(mods)).toEqual(["a", "b", "c", "a"]);
  expect(() => computeWaves(mods)).toThrow(DagError);
  expect(() => computeWaves(mods)).toThrow("a → b → c → a");
  expect(findCycle([m("x", ["x"])])).toEqual(["x", "x"]);
});

test("an unknown dependency is an error", () => {
  expect(() => computeWaves([m("a", ["ghost"])])).toThrow("unknown module ghost");
});

test("validateModules reports every problem in one list", () => {
  const ir = {
    globalTypes: [{ name: "Token", targetPath: "a.go", definition: "type Token struct{}" }],
    modules: [m("a"), m("a"), m("b", ["nope"], { targetPath: "../escape.go" }), m("c", ["c"], { testNamePrefix: "Testa" })],
  };
  const errors = validateModules(ir, { min: 3, max: 12 });
  const all = errors.join("\n");
  expect(all).toContain("duplicate module id: a");
  expect(all).toContain("duplicate testNamePrefix: Testa");
  expect(all).toContain("'..' not allowed");
  expect(all).toContain("module b depends on unknown module nope");
  expect(all).toContain("module c depends on itself");
  expect(all).toContain("global type Token targetPath a.go is also a module file");
});

test("validateModules enforces the 3–12 module range and accepts a clean IR", () => {
  const ok = { globalTypes: [{ name: "T", targetPath: "types.go", definition: "type T int" }], modules: [m("a"), m("b", ["a"]), m("c", ["b"])] };
  expect(validateModules(ok)).toEqual([]);
  expect(validateModules({ globalTypes: [], modules: [m("a"), m("b")] })[0]).toContain("expected 3–12 modules, got 2");
  const many = Array.from({ length: 13 }, (_, i) => m("m" + i));
  expect(validateModules({ globalTypes: [], modules: many })[0]).toContain("got 13");
});
