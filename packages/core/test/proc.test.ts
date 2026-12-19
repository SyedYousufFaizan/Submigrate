import { expect, test } from "bun:test";
import os from "node:os";
import { CommandRejectedError, runCmd, splitCommand } from "../src/util/proc";

test("splitCommand handles quotes and keeps ^$", () => {
  expect(splitCommand("go test -count=1 -run ^$ ./...")).toEqual(["go", "test", "-count=1", "-run", "^$", "./..."]);
  expect(splitCommand(`a "b c" 'd e'`)).toEqual(["a", "b c", "d e"]);
});

test("splitCommand rejects shell syntax outside quotes", () => {
  expect(() => splitCommand("a | b")).toThrow(CommandRejectedError);
  expect(() => splitCommand("a && b")).toThrow(CommandRejectedError);
  expect(() => splitCommand("echo $(whoami)")).toThrow(CommandRejectedError);
});

test("runCmd rejects programs outside the allowlist", async () => {
  await expect(runCmd("rm -rf /tmp/x", { cwd: os.tmpdir(), timeoutMs: 1000 })).rejects.toThrow(CommandRejectedError);
});

test("runCmd runs bun, never passes API keys, and times out", async () => {
  process.env.SUBQ_API_KEY_TEST_LEAK = "sk-should-not-leak";
  const r = await runCmd(["bun", "-e", "console.log(Object.keys(process.env).filter(k => /KEY/.test(k)).length)"], { cwd: os.tmpdir(), timeoutMs: 10_000 });
  expect(r.exitCode).toBe(0);
  expect(r.stdout.trim()).toBe("0");
  const t = await runCmd(["bun", "-e", "setTimeout(() => {}, 10000)"], { cwd: os.tmpdir(), timeoutMs: 300 });
  expect(t.timedOut).toBe(true);
});
