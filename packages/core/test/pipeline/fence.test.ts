import { expect, test } from "bun:test";
import { largestFence } from "../../src/pipeline/lower";

test("largestFence picks the biggest fenced block and ignores empty ones", () => {
  const t = "intro\n```go\npackage a\n\nfunc A() {}\n```\nmiddle\n```\nx\n```\n```\n\n```\nDONE: ok";
  expect(largestFence(t)).toBe("package a\n\nfunc A() {}\n");
});

test("largestFence handles longer fences and returns undefined without one", () => {
  expect(largestFence("````ts\nconst a = \"```\";\n````\n")).toBe("const a = \"```\";\n");
  expect(largestFence("no code here")).toBeUndefined();
});
