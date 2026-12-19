import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SCRATCH = "/private/tmp/claude-501/s/117007315666/scratchpad/A5";

/** A fresh temp folder (under the agent scratchpad when it exists, else the OS temp dir). */
export function tempDir(prefix: string): string {
  let base = os.tmpdir();
  try {
    fs.mkdirSync(SCRATCH, { recursive: true });
    base = SCRATCH;
  } catch {
    // fall back to os.tmpdir()
  }
  return fs.mkdtempSync(path.join(base, prefix));
}

export function writeFiles(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

const GIT_ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

export function git(cwd: string, args: string[], date = "2024-01-01T00:00:00+00:00"): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    encoding: "utf8",
  });
}

/** A tiny python repo with two commits: calc.py + tests/test_calc.py. */
export function makeTinyRepo(): string {
  const dir = tempDir("tiny-repo-");
  git(dir, ["init", "-q", "-b", "main"]);
  writeFiles(dir, { "calc.py": "def add(a, b):\n    return a + b\n", "README.md": "# calc\n" });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "first commit: add"], "2024-01-01T00:00:00+00:00");
  writeFiles(dir, {
    "calc.py": "def add(a, b):\n    return a + b\n\n\ndef sub(a, b):\n    return a - b\n",
    "tests/test_calc.py": "from calc import add, sub\n\n\ndef test_add():\n    assert add(1, 2) == 3\n\n\ndef test_sub():\n    assert sub(3, 2) == 1\n",
    "poetry.lock": "# lock\n",
  });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "second commit: sub + tests"], "2024-01-02T00:00:00+00:00");
  return dir;
}
