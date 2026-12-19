import { expect, test } from "bun:test";
import path from "node:path";
import { isInside, safeJoin, UnsafePathError } from "../src/util/paths";

const root = "/private/tmp/submigrate-paths-root";

test("safeJoin accepts normal relative paths", () => {
  expect(safeJoin(root, "a/b.go")).toBe(path.join(root, "a/b.go"));
  expect(safeJoin(root, "main.go")).toBe(path.join(root, "main.go"));
  expect(safeJoin(root, "./x/y.rs")).toBe(path.join(root, "x/y.rs"));
});

test("safeJoin rejects escapes", () => {
  for (const bad of ["../x", "a/../../x", "a/..", "/etc/passwd", "~", "~/x", "a\\b", "", ".", "a\0b"]) {
    expect(() => safeJoin(root, bad)).toThrow(UnsafePathError);
  }
});

test("isInside", () => {
  expect(isInside(root, root)).toBe(true);
  expect(isInside(root, root + "/a")).toBe(true);
  expect(isInside(root, root + "-other/a")).toBe(false);
  expect(isInside(root, "/private/tmp")).toBe(false);
});
