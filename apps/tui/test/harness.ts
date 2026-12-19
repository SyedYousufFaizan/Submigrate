// Shared pieces for the controller and screen tests: a config with a made-up key, a toy repo folder, a controller wired to the
// toy-language fake Savant (packages/core/test/pipeline/toy-run.ts), and small waiting helpers. No network, no real Savant.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, type Config } from "@submigrate/core/config";
import type { DialogState } from "../src/store";
import { Controller, type ControllerDeps, type Editor, type TerminalHandoff } from "../src/controller";

export { fakeSubqFetch, hangUntilAborted, packedToyRun, redToyRun } from "../../../packages/core/test/pipeline/toy-run";

export function testConfig(runsDir: string, env: Record<string, string> = {}): Config {
  const cfg = loadConfig({ SUBQ_API_KEY: "test-key-not-real", SUBMIGRATE_WORKER: "savant", SUBMIGRATE_WORKER_CONCURRENCY: "1", ...env });
  cfg.runsDir = runsDir;
  return cfg;
}

export async function tmpDir(bases: string[], prefix = "sm-tui-"): Promise<string> {
  const d = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix)));
  bases.push(d);
  return d;
}

/** A small Python-looking folder the toy pipeline can "migrate". */
export function toyRepo(base: string, name = "toy-lib"): string {
  const repo = path.join(base, name);
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  for (const id of ["alpha", "beta", "gamma"]) fs.writeFileSync(path.join(repo, "src", id + ".py"), "def " + id + "(x):\n    return x\n");
  return repo;
}

export async function waitFor(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for " + what);
    await Bun.sleep(5);
  }
}

export interface Answers {
  dialogs: Omit<DialogState, "id">[];
}

/** A confirm() that records every question and answers from the list (yes when the list is empty). */
export function scriptedConfirm(answers: boolean[] = []): { confirm: NonNullable<ControllerDeps["confirm"]>; dialogs: Omit<DialogState, "id">[] } {
  const dialogs: Omit<DialogState, "id">[] = [];
  return {
    dialogs,
    confirm: async (d) => {
      dialogs.push(d);
      return answers.length > 0 ? answers.shift()! : true;
    },
  };
}

/** An editor that "edits" by running a function, and notes when it was opened. */
export function fakeEditor(edit?: (file: string) => void | Promise<void>, available = true): Editor & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    available: () => available,
    open: async (file) => {
      opened.push(file);
      await edit?.(file);
    },
  };
}

/** A terminal hand-over that remembers what happened, in order (shared with the editor's calls through `log`). */
export function fakeTerminal(log: string[]): TerminalHandoff {
  return {
    suspend: async () => void log.push("suspend"),
    resume: async () => void log.push("resume"),
  };
}

export const noteTexts = (c: Controller): string[] => c.store.getSnapshot().notes.map((n) => n.text);
/** Every line of the feed, run lines and the app's notes, without their indentation. */
export const feedTexts = (c: Controller): string[] => [...c.store.getSnapshot().view.terminal.map((t) => t.text), ...noteTexts(c)].map((t) => t.trim());
