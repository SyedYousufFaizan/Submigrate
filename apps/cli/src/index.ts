#!/usr/bin/env bun
import { Command } from "commander";
import { redactError } from "@submigrate/core/util/redact";
import { register as registerPing } from "./commands/ping";
import { register as registerToolchains } from "./commands/toolchains";
import { register as registerPack } from "./commands/pack";
import { register as registerStudio } from "./commands/studio";
import { register as registerLift } from "./commands/lift";
import { register as registerRed } from "./commands/red";
import { register as registerLower } from "./commands/lower";
import { register as registerAsk } from "./commands/ask";
import { register as registerVerify } from "./commands/verify";
import { register as registerExport } from "./commands/export";
import { openTuiIfBare, register as registerTui } from "./commands/tui";
import { register as registerResume } from "./commands/resume";
import { register as registerStatus } from "./commands/status";
import { register as registerRun } from "./commands/run";
import { register as registerPending } from "./commands/pending";

const program = new Command("submigrate")
  .description("Whole-repo code migration powered by SubQ Savant 1.4")
  .option("--runs-dir <dir>", "where runs are stored (default ./runs)")
  .option("--json", "machine-readable output on stdout")
  .option("--yes", "never prompt")
  .option("--quiet", "less output")
  .option("--verbose", "more output");

registerPing(program);
registerToolchains(program);
registerPack(program);
registerStudio(program);
registerRun(program);
registerLift(program);
registerRed(program);
registerLower(program);
registerVerify(program);
registerAsk(program);
registerExport(program);
registerTui(program);
registerResume(program);
registerStatus(program);
registerPending(program);

(async () => {
  // No command, in a terminal: the interactive app. Anything else (a command, --help, a pipe) goes through commander as before.
  if (await openTuiIfBare(program)) return;
  await program.parseAsync(process.argv);
})().catch((err: unknown) => {
  const msg = redactError(err);
  console.error("error: " + msg);
  process.exit(err instanceof Error && err.name === "ConfigError" ? 3 : 1);
});
