// Git helpers for the packer (SPEC §12.1, §12.4 section 3).
import fs from "node:fs";
import path from "node:path";
import { runCmd } from "../util/proc";
import { LOCKFILES, normalizeText } from "./walk";

const GITHUB_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(?:\.git)?\/?$/;

/** Environment for read-only git commands: ignore user/system config so output is the same everywhere. */
const PURE_GIT_ENV: Record<string, string> = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };

export const PER_COMMIT_CAP_TOKENS = 40_000;
const BYTES_PER_TOKEN = 3.6;

export function estTokensForBytes(bytes: number): number {
  return Math.ceil(bytes / BYTES_PER_TOKEN);
}

/** Clone a public GitHub repo with full history (no tags) into dest. */
export async function cloneRepo(url: string, dest: string): Promise<void> {
  if (!GITHUB_URL.test(url.trim())) throw new Error("only https://github.com/<owner>/<repo> URLs can be cloned: " + url);
  const target = path.resolve(dest);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const r = await runCmd(["git", "clone", "--no-tags", "--quiet", "--", url.trim(), target], {
    cwd: path.dirname(target),
    timeoutMs: 600_000,
    env: { GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.timedOut) throw new Error("git clone timed out after 600 s: " + url);
  if (r.exitCode !== 0) throw new Error("git clone failed (exit " + r.exitCode + "): " + r.stderr.trim().slice(-800));
}

/** True when dir is inside a git work tree. */
export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    const r = await runCmd(["git", "rev-parse", "--is-inside-work-tree"], { cwd: dir, timeoutMs: 30_000, env: PURE_GIT_ENV });
    return r.exitCode === 0 && r.stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function headSha(dir: string): Promise<string> {
  const r = await runCmd(["git", "rev-parse", "HEAD"], { cwd: dir, timeoutMs: 30_000, env: PURE_GIT_ENV });
  if (r.exitCode !== 0) throw new Error("git rev-parse HEAD failed: " + r.stderr.trim().slice(0, 500));
  return r.stdout.trim();
}

function pathspec(): string[] {
  return ["--", ".", ...[...LOCKFILES].sort().map((f) => ":(exclude,glob)**/" + f)];
}

export interface HistoryResult {
  /** Section-3 body: commits newest first, separated by a blank line, ending with "\n" (or "" when empty). */
  text: string;
  commitsIncluded: number;
  commitsTotal: number;
  newest?: string;
  oldest?: string;
  truncatedCommits: number;
}

function capCommit(text: string, capBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= capBytes) return { text, truncated: false };
  const lines = text.split("\n");
  const room = capBytes - 64;
  let used = 0;
  let keep = 0;
  for (const line of lines) {
    const b = Buffer.byteLength(line, "utf8") + 1;
    if (used + b > room) break;
    used += b;
    keep++;
  }
  const more = lines.length - keep;
  return { text: lines.slice(0, keep).join("\n") + "\n[diff truncated: " + more + " more lines]", truncated: true };
}

/** git log -p, newest first, each commit capped, added until budgetTokens would be exceeded. */
export async function history(sourceDir: string, budgetTokens: number, perCommitCapTokens = PER_COMMIT_CAP_TOKENS): Promise<HistoryResult> {
  const RS = "\x1e";
  const r = await runCmd(
    [
      "git", "-c", "core.quotepath=off", "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "-c", "log.showSignature=false",
      "log", "-p", "--no-color", "--no-ext-diff", "--date=iso-strict", "--format=%x1ecommit %H%nDate: %ad%n%n%B", ...pathspec(),
    ],
    { cwd: sourceDir, timeoutMs: 600_000, env: PURE_GIT_ENV, maxOutputBytes: 256 * 1024 * 1024 },
  );
  if (r.exitCode !== 0) {
    // An empty repo (no commits) is not an error for packing.
    if (/does not have any commits|bad default revision/i.test(r.stderr)) return { text: "", commitsIncluded: 0, commitsTotal: 0, truncatedCommits: 0 };
    throw new Error("git log failed: " + r.stderr.trim().slice(0, 500));
  }
  const records = r.stdout.split(RS).slice(1);
  if (r.truncated && records.length > 0) records.pop(); // last record may be cut off
  let commitsTotal = records.length;
  if (r.truncated) {
    const c = await runCmd(["git", "rev-list", "--count", "HEAD", ...pathspec()], { cwd: sourceDir, timeoutMs: 120_000, env: PURE_GIT_ENV });
    const n = Number(c.stdout.trim());
    if (c.exitCode === 0 && Number.isFinite(n)) commitsTotal = n;
  }

  const capBytes = Math.floor(perCommitCapTokens * BYTES_PER_TOKEN);
  const budgetBytes = Math.floor(budgetTokens * BYTES_PER_TOKEN);
  const parts: string[] = [];
  let used = 0;
  let truncatedCommits = 0;
  let newest: string | undefined;
  let oldest: string | undefined;
  for (const rec of records) {
    const clean = normalizeText(rec).replace(/\n+$/, "");
    const capped = capCommit(clean, capBytes);
    const piece = capped.text + "\n";
    const b = Buffer.byteLength(piece, "utf8") + (parts.length > 0 ? 1 : 0);
    if (used + b > budgetBytes) break;
    used += b;
    parts.push(piece);
    if (capped.truncated) truncatedCommits++;
    const sha = /^commit ([0-9a-f]+)/.exec(clean)?.[1];
    if (sha) {
      newest ??= sha;
      oldest = sha;
    }
  }
  return { text: parts.join("\n"), commitsIncluded: parts.length, commitsTotal, newest, oldest, truncatedCommits };
}
