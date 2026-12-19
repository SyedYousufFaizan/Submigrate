import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { fail } from "../context";
import { exitWith, openRunOrExit } from "../exec";

/** Never exported: the packed archive (large, contains the whole source and reference) and the cloned source repo. */
const EXCLUDE = new Set(["pack/prefix.txt", "source"]);
const SKIP_DIRS = new Set(["node_modules", ".venv", "target", "__pycache__", ".git"]);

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

export function register(program: Command): void {
  program
    .command("export")
    .description("Copy a run's workspace, IR, reports, events, call records and manifest to a folder (not the packed archive, not the source repo)")
    .argument("<runId>", "run id (see `submigrate status`)")
    .requiredOption("--out <dir>", "destination folder (must be empty or not exist)")
    .action(async (runId: string, opts: { out: string }, cmd: Command) => {
      const run = await openRunOrExit(cmd, runId);
      const out = path.resolve(opts.out);
      if (fs.existsSync(out) && fs.readdirSync(out).length > 0) fail("--out must be an empty or new folder: " + out, 3);
      try {
        const n = copyRunFolder(run.dir, out);
        console.log("exported " + n + " files to " + out + " (without pack/prefix.txt and source/)");
      } catch (err) {
        exitWith(err);
      }
    });
}
