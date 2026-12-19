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

// TUI_PLAN.md §3, §7: the TUI owns the screen while it runs, so core never prints. Messages go to callbacks and events.
test("packages/core/src never writes to the terminal (no console.*, no process.stdout / process.stderr)", () => {
  const src = path.join(import.meta.dir, "..", "src");
  const offenders = walk(src).flatMap((f) => {
    const text = fs.readFileSync(f, "utf8");
    return /\bconsole\.(log|info|warn|error|debug|trace|dir|table)\s*\(/.test(text) || /\bprocess\.std(out|err)\b/.test(text) ? [path.relative(src, f)] : [];
  });
  expect(offenders).toEqual([]);
});
