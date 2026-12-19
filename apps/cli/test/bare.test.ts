// `submigrate` with no command opens the terminal app only in a terminal. Without one (a pipe, CI, a script) it prints the help, as before.
import { expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";

const CLI = path.join(import.meta.dir, "..", "src", "index.ts");

async function run(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  // cwd is the temp folder: Bun loads .env from the working directory, and there is none there.
  const p = Bun.spawn(["bun", CLI, ...args], { cwd: os.tmpdir(), env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? os.tmpdir(), NO_COLOR: "1" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
}

test("no command and no terminal: the help goes to stderr and the exit code is 1, exactly as before the terminal app", async () => {
  const r = await run([]);
  expect(r.code).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toStartWith("Usage: submigrate [options] [command]");
  expect(r.stderr).toContain("tui [options] [runId]");
});

test("global options alone (--json, --yes, --runs-dir) do not open the app either", async () => {
  for (const args of [["--json"], ["--yes"], ["--runs-dir", "somewhere"]]) {
    const r = await run(args);
    expect(r.code).toBe(1);
    expect(r.stderr).toStartWith("Usage: submigrate [options] [command]");
  }
});

test("the terminal app command itself still needs a terminal", async () => {
  const r = await run(["tui"]);
  expect(r.code).toBe(3);
  expect(r.stderr).toContain("the terminal app needs an interactive terminal");
});

test("an unknown command is still reported as one", async () => {
  const r = await run(["nonsense"]);
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("unknown command 'nonsense'");
});
