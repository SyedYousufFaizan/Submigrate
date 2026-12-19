import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(ent.name)) out.push(p);
  }
  return out;
}

test("packages/core/src uses no Bun.* APIs (must stay Node-compatible)", () => {
  const src = path.join(import.meta.dir, "..", "src");
  const offenders = walk(src).filter((f) => fs.readFileSync(f, "utf8").includes("Bun."));
  expect(offenders).toEqual([]);
});
