import { expect, test } from "bun:test";
import { headSha, history, isGitRepo } from "../../src/packer/git";
import { git, makeTinyRepo, tempDir, writeFiles } from "./helpers";

test("history is newest first, excludes lockfiles, and has no author names", async () => {
  const dir = makeTinyRepo();
  expect(await isGitRepo(dir)).toBe(true);
  const sha = await headSha(dir);
  expect(sha).toMatch(/^[0-9a-f]{40}$/);
  const h = await history(dir, 900_000);
  expect(h.commitsTotal).toBe(2);
  expect(h.commitsIncluded).toBe(2);
  expect(h.newest).toBe(sha);
  expect(h.text).toMatch(new RegExp("^commit " + sha + "\nDate: 2024-01-02T00:00:00(Z|\\+00:00)\n\nsecond commit"));
  expect(h.text.indexOf("second commit")).toBeLessThan(h.text.indexOf("first commit"));
  expect(h.text).toContain("+def sub(a, b):");
  expect(h.text).not.toContain("poetry.lock");
  expect(h.text).not.toContain("Author");
  expect(h.text.endsWith("\n")).toBe(true);
  expect(h.truncatedCommits).toBe(0);
});

test("history respects the budget (stops at the first commit that does not fit)", async () => {
  const dir = makeTinyRepo();
  const all = await history(dir, 900_000);
  const firstLen = Buffer.byteLength(all.text.split("\ncommit ")[0]!);
  const h = await history(dir, Math.ceil((firstLen + 2) / 3.6));
  expect(h.commitsIncluded).toBe(1);
  expect(h.commitsTotal).toBe(2);
  expect(h.text).toContain("second commit");
  expect(h.text).not.toContain("first commit");
  const none = await history(dir, 1);
  expect(none.commitsIncluded).toBe(0);
  expect(none.text).toBe("");
});

test("history caps each commit and marks the truncation", async () => {
  const dir = tempDir("git-cap-");
  git(dir, ["init", "-q"]);
  writeFiles(dir, { "big.txt": Array.from({ length: 2000 }, (_, i) => "line " + i).join("\n") + "\n" });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "big"]);
  const h = await history(dir, 900_000, 500);
  expect(h.truncatedCommits).toBe(1);
  expect(h.text).toMatch(/\[diff truncated: \d+ more lines\]\n$/);
  expect(Buffer.byteLength(h.text)).toBeLessThanOrEqual(500 * 3.6 + 1);
});
