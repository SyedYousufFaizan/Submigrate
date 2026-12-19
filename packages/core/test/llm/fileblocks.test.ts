import { expect, test } from "bun:test";
import { looksLikePlaceholder, parseFileBlocks, renderFileBlocks, stripSingleFence, unsafePathReason } from "../../src/llm/fileblocks";

test("two files are parsed with their exact content and a trailing newline", () => {
  const r = parseFileBlocks(
    "intro text\n=== FILE: a.go ===\npackage x\n\nfunc A() {}\n=== END FILE ===\nnotes\n=== FILE: dir/b_test.go ===\npackage x\n=== END FILE ===\n",
  );
  expect(r.files).toEqual([
    { path: "a.go", content: "package x\n\nfunc A() {}\n" },
    { path: "dir/b_test.go", content: "package x\n" },
  ]);
  expect(r.rejected).toEqual([]);
  expect(r.warnings).toEqual([]);
  expect(r.outside).toBe("intro text\nnotes");
});

test("a content wrapped in one code fence loses the fence", () => {
  const r = parseFileBlocks("=== FILE: a.py ===\n```python\nprint(1)\n```\n=== END FILE ===");
  expect(r.files[0]!.content).toBe("print(1)\n");
});

test("fences inside the content are real content (markdown file)", () => {
  const md = "```bash\nls\n```\ntext\n```bash\npwd\n```";
  const r = parseFileBlocks("=== FILE: README.md ===\n" + md + "\n=== END FILE ===");
  expect(r.files[0]!.content).toBe(md + "\n");
  expect(stripSingleFence(["```", "x", "```"])).toEqual(["x"]);
});

test("unsafe paths are rejected: ../x, /abs and a\\b", () => {
  const r = parseFileBlocks(
    ["../x", "/abs", "a\\b", "ok/c.txt", "a/../b", "~/h"]
      .map((p) => "=== FILE: " + p + " ===\nz\n=== END FILE ===\n")
      .join(""),
  );
  expect(r.files.map((f) => f.path)).toEqual(["ok/c.txt"]);
  expect(r.rejected.map((x) => x.path)).toEqual(["../x", "/abs", "a\\b", "a/../b", "~/h"]);
  expect(unsafePathReason("src/lib.rs")).toBeNull();
  expect(unsafePathReason("")).not.toBeNull();
});

test("duplicate path: last wins, with a warning", () => {
  const r = parseFileBlocks("=== FILE: a.txt ===\none\n=== END FILE ===\n=== FILE: b.txt ===\nb\n=== END FILE ===\n=== FILE: a.txt ===\ntwo\n=== END FILE ===\n");
  expect(r.files).toEqual([
    { path: "b.txt", content: "b\n" },
    { path: "a.txt", content: "two\n" },
  ]);
  expect(r.warnings.length).toBe(1);
  expect(r.warnings[0]).toContain("a.txt");
});

test("a block with no END line before the next header is kept; one cut off at the end is dropped", () => {
  const r = parseFileBlocks("=== FILE: a.txt ===\nA\n=== FILE: b.txt ===\nB\n=== END FILE ===\n=== FILE: c.txt ===\nC");
  expect(r.files.map((f) => f.path)).toEqual(["a.txt", "b.txt"]);
  expect(r.warnings.length).toBe(2);
});

test("CRLF input, ./ prefix and backticked paths are normalised", () => {
  const r = parseFileBlocks("=== FILE: `./src/a.rs` ===\r\nfn a() {}\r\n=== END FILE ===\r\n");
  expect(r.files).toEqual([{ path: "src/a.rs", content: "fn a() {}\n" }]);
});

test("renderFileBlocks round-trips through parseFileBlocks", () => {
  const files = [
    { path: "a.go", content: "package a\n" },
    { path: "b/c.go", content: "package b\n\nvar X = 1" },
  ];
  const back = parseFileBlocks(renderFileBlocks(files));
  expect(back.files).toEqual([
    { path: "a.go", content: "package a\n" },
    { path: "b/c.go", content: "package b\n\nvar X = 1\n" },
  ]);
});

test("accepts a footer without the closing ===", () => {
  const r = parseFileBlocks("=== FILE: a.go ===\npackage a\n=== END FILE\nDONE: ok");
  expect(r.files).toEqual([{ path: "a.go", content: "package a\n" }]);
});

test("reads 'FILE: path' labels followed by code fences (label fenced or bare)", () => {
  const t = "Diagnosis.\n\n```\nFILE: a.go\n```\n\n```go\npackage a\n```\n\nFILE: b/c.go\n```go\npackage c\n\nfunc C() {}\n```\nDONE: ok";
  const r = parseFileBlocks(t);
  expect(r.files).toEqual([
    { path: "a.go", content: "package a\n" },
    { path: "b/c.go", content: "package c\n\nfunc C() {}\n" },
  ]);
  expect(r.warnings.some((w) => w.includes("labels"))).toBe(true);
});

test("labeled fences: unsafe paths are rejected and unclosed fences ignored", () => {
  expect(parseFileBlocks("**FILE: ../x.go**\n```go\nx\n```\n").rejected.map((r) => r.path)).toEqual(["../x.go"]);
  expect(parseFileBlocks("FILE: a.go\n```go\npackage a\n").files).toEqual([]);
});

test("real === FILE blocks win; labels are only a fallback", () => {
  const r = parseFileBlocks("=== FILE: a.go ===\npackage a\n=== END FILE ===\nFILE: b.go\n```go\npackage b\n```\n");
  expect(r.files.map((f) => f.path)).toEqual(["a.go"]);
});

test("a duplicate block that elides code does not replace the complete one", () => {
  const t = "=== FILE: a.go ===\npackage a\n\nfunc A() {}\n=== END FILE ===\n=== FILE: a.go ===\npackage a\n\n... (as above but faster)\n=== END FILE ===\n";
  const r = parseFileBlocks(t);
  expect(r.files).toEqual([{ path: "a.go", content: "package a\n\nfunc A() {}\n" }]);
  expect(looksLikePlaceholder("x\n// ... rest unchanged\n")).toBe(true);
  expect(looksLikePlaceholder("args ...string\nfmt.Println(xs...)\n")).toBe(false);
});
