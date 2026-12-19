// Shared glue for the stage commands: open a run, show live output, run stages, turn the result into an exit code.
import type { Command } from "commander";
import { ConfigError } from "@submigrate/core/config";
import { openRun, type Run } from "@submigrate/core/run";
import { redactError } from "@submigrate/core/util/redact";
import { fail, getConfig, type GlobalOpts } from "./context";
import { attachRenderer } from "./render";
import { runStages, type StageRunOpts } from "./stages";

const isConfigError = (e: unknown): boolean => e instanceof ConfigError || (e instanceof Error && e.name === "ConfigError");

/** Exit with code 3 for bad input/config (unknown run, missing key), code 1 for anything else. */
export function exitWith(err: unknown): never {
  return fail(redactError(err), isConfigError(err) ? 3 : 1);
}

export async function openRunOrExit(cmd: Command, runId: string): Promise<Run> {
  try {
    return await openRun(getConfig(cmd), runId);
  } catch (err) {
    return exitWith(err);
  }
}

/** Run the stages with the live renderer attached. Returns the process exit code (0 ok, 1 error, 2 partial). */
export async function driveRun(run: Run, g: GlobalOpts, o: StageRunOpts, replayHistory = false): Promise<number> {
  const renderer = attachRenderer(run, { json: g.json === true, quiet: g.quiet === true, verbose: g.verbose === true });
  if (replayHistory) for (const e of await run.events.readAll()) renderer.feed(e);
  const log = g.json || g.quiet ? (l: string): void => console.error(l) : (l: string): void => console.log(l);
  let result;
  try {
    result = await runStages(run, { ...o, yes: g.yes === true, log });
  } finally {
    await run.events.flush();
    renderer.detach();
  }
  if (result.status === "failed") {
    console.error("error: " + redactError(result.error));
    return 1;
  }
  return result.status === "partial" ? 2 : 0;
}
