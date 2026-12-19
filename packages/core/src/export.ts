// Copy a run folder for sharing (`submigrate export`, the TUI's /export): everything but the packed archive and the cloned source.
import fs from "node:fs";
import path from "node:path";

/** Never exported: the packed archive (large, contains the whole source and reference) and the cloned source repo. */
const EXCLUDE = new Set(["pack/prefix.txt", "source"]);
const SKIP_DIRS = new Set(["node_modules", ".venv", "target", "__pycache__", ".git"]);

/** Copies a run folder to `to` (created if needed), skipping symlinks and build folders. Returns the number of files copied. */
export function copyRunFolder(from: string, to: string): number {
  let files = 0;
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (EXCLUDE.has(r) || e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        fs.mkdirSync(path.join(to, r), { recursive: true });
        walk(r);
      } else if (e.isFile()) {
        fs.copyFileSync(path.join(from, r), path.join(to, r));
        files++;
      }
    }
  };
  fs.mkdirSync(to, { recursive: true });
  walk("");
  return files;
}
