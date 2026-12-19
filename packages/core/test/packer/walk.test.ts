import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { normalizeText, pathSkipReason, walkRepo } from "../../src/packer/walk";
import { git, tempDir, writeFiles } from "./helpers";

const BOM = String.fromCharCode(0xfeff);

test("normalizeText strips BOM and CRLF", () => {
  expect(normalizeText(BOM + "a\r\nb\rc\n")).toBe("a\nb\nc\n");
});

test("pathSkipReason", () => {
  expect(pathSkipReason("node_modules/x/index.js")).toContain("node_modules");
  expect(pathSkipReason("a/__pycache__/x.pyc")).toContain("__pycache__");
  expect(pathSkipReason("go.sum")).toBe("lockfile");
  expect(pathSkipReason("web/Cargo.lock")).toBe("lockfile");
  expect(pathSkipReason("app.min.js")).toBe("minified");
  expect(pathSkipReason("logo.PNG")).toBe("image");
  expect(pathSkipReason("f.woff2")).toBe("font");
  expect(pathSkipReason("a.tar.gz")).toBe("archive");
  expect(pathSkipReason("src/main.go")).toBeNull();
  expect(pathSkipReason("targets.py")).toBeNull();
});

test("folder walk applies skip rules and records every skip", async () => {
  const dir = tempDir("walk-folder-");
  writeFiles(dir, {
    "src/a.py": BOM + "print(1)\r\n",
    "node_modules/x/index.js": "x",
    "package-lock.json": "{}",
    "bin.dat": new Uint8Array([1, 2, 0, 3]),
    "big.txt": "x".repeat(1024 * 1024 + 1),
    "img.png": "png",
    "app.min.js": "a",
    "z.md": "z\n",
  });
  const r = await walkRepo(dir);
  expect(r.git).toBe(false);
  expect(r.files.map((f) => f.path)).toEqual(["src/a.py", "z.md"]);
  expect(r.files[0]!.content).toBe("print(1)\n");
  expect(r.files[0]!.bytes).toBe(9);
  const reasons = Object.fromEntries(r.skipped.map((s) => [s.path, s.reason]));
  expect(reasons["node_modules/"]).toContain("node_modules");
  expect(reasons["package-lock.json"]).toBe("lockfile");
  expect(reasons["bin.dat"]).toBe("binary");
  expect(reasons["big.txt"]).toContain("over 1 MB");
  expect(reasons["img.png"]).toBe("image");
  expect(reasons["app.min.js"]).toBe("minified");
});

test("git walk uses git ls-files (respects .gitignore) and collapses skipped dirs", async () => {
  const dir = tempDir("walk-git-");
  git(dir, ["init", "-q"]);
  writeFiles(dir, { ".gitignore": "ignored.txt\n", "ignored.txt": "no", "b.py": "b\n", "a.py": "a\n", "vendor/x/y.go": "1", "vendor/z.go": "2" });
  git(dir, ["add", "-A"]);
  const r = await walkRepo(dir);
  expect(r.git).toBe(true);
  expect(r.files.map((f) => f.path)).toEqual([".gitignore", "a.py", "b.py"]);
  expect(r.skipped).toEqual([{ path: "vendor/", reason: "skipped directory vendor (2 files)" }]);
  expect(fs.existsSync(path.join(dir, "ignored.txt"))).toBe(true);
});
