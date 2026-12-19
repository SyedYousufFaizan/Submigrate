import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copyRunFolder } from "../src/commands/export";

const bases: string[] = [];
afterAll(() => {
  for (const b of bases) fs.rmSync(b, { recursive: true, force: true });
});

function put(root: string, rel: string, content: string): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  walk("");
  return out.sort();
}

function fakeRunDir(): { base: string; from: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sm-export-"));
  bases.push(base);
  const from = path.join(base, "run");
  put(from, "state.json", "{}");
  put(from, "events.jsonl", "{}\n");
  put(from, "ir/feature_ir.json", "{}");
  put(from, "calls/001-lift.json", "{}");
  put(from, "reports/equivalence_report.json", "{}");
  put(from, "workspace/src/a.js", "a");
  put(from, "workspace/src/deeper/b.js", "b");
  put(from, "oracle/submigrate_oracle_source.js", "o");
  put(from, "pack/manifest.json", "{}");
  put(from, "pack/prefix.txt", "HUGE");
  put(from, "source/repo/file.py", "x = 1");
  return { base, from };
}

test("copyRunFolder copies everything except pack/prefix.txt and source/", () => {
  const { base, from } = fakeRunDir();
  const to = path.join(base, "out");
  const n = copyRunFolder(from, to);
  expect(listFiles(to)).toEqual([
    "calls/001-lift.json",
    "events.jsonl",
    "ir/feature_ir.json",
    "oracle/submigrate_oracle_source.js",
    "pack/manifest.json",
    "reports/equivalence_report.json",
    "state.json",
    "workspace/src/a.js",
    "workspace/src/deeper/b.js",
  ]);
  expect(n).toBe(9);
  expect(fs.readFileSync(path.join(to, "workspace/src/deeper/b.js"), "utf8")).toBe("b");
  expect(fs.existsSync(path.join(to, "source"))).toBe(false);
  expect(fs.existsSync(path.join(to, "pack", "prefix.txt"))).toBe(false);
  // the original is untouched
  expect(fs.existsSync(path.join(from, "pack", "prefix.txt"))).toBe(true);
  expect(fs.existsSync(path.join(from, "source", "repo", "file.py"))).toBe(true);
});

test("copyRunFolder skips node_modules, .git and the other build folders at any depth", () => {
  const { base, from } = fakeRunDir();
  put(from, "workspace/node_modules/dep/index.js", "x");
  put(from, "workspace/pkg/node_modules/dep/index.js", "x");
  put(from, "workspace/.git/HEAD", "ref");
  put(from, "workspace/.venv/bin/python", "x");
  put(from, "workspace/target/debug/app", "x");
  put(from, "workspace/__pycache__/m.pyc", "x");
  put(from, "workspace/pkg/real.js", "keep");
  const to = path.join(base, "out2");
  copyRunFolder(from, to);
  const files = listFiles(to);
  expect(files).toContain("workspace/pkg/real.js");
  expect(files.filter((f) => /node_modules|\.git|\.venv|target|__pycache__/.test(f))).toEqual([]);
  expect(fs.existsSync(path.join(to, "workspace", "node_modules"))).toBe(false);
});

test("copyRunFolder only excludes pack/prefix.txt and source/ at the top of the run folder", () => {
  const { base, from } = fakeRunDir();
  put(from, "workspace/source/keep.js", "keep"); // a module folder that happens to be called source
  put(from, "workspace/pack/prefix.txt", "keep");
  const to = path.join(base, "out3");
  copyRunFolder(from, to);
  const files = listFiles(to);
  expect(files).toContain("workspace/source/keep.js");
  expect(files).toContain("workspace/pack/prefix.txt");
  expect(files).not.toContain("pack/prefix.txt");
});

test("copyRunFolder does not follow symlinks", () => {
  const { base, from } = fakeRunDir();
  const outside = path.join(base, "outside.txt");
  fs.writeFileSync(outside, "secret");
  fs.symlinkSync(outside, path.join(from, "link.txt"));
  fs.symlinkSync(base, path.join(from, "linkdir"));
  const to = path.join(base, "out4");
  copyRunFolder(from, to);
  expect(fs.existsSync(path.join(to, "link.txt"))).toBe(false);
  expect(fs.existsSync(path.join(to, "linkdir"))).toBe(false);
});

test("copyRunFolder creates the destination, even for an empty run folder", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sm-export-"));
  bases.push(base);
  const from = path.join(base, "empty");
  fs.mkdirSync(from);
  const to = path.join(base, "nested", "out");
  expect(copyRunFolder(from, to)).toBe(0);
  expect(fs.statSync(to).isDirectory()).toBe(true);
});
