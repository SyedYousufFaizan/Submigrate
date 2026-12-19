import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { copyRunFolder } from "@submigrate/core/export";
import { fail } from "../context";
import { exitWith, openRunOrExit } from "../exec";

export { copyRunFolder };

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
