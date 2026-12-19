// Stage 0: build the immutable archive (SPEC §12). Byte-exact and deterministic.
import fs from "node:fs";
import path from "node:path";
import { PackManifest, type EventInput, type PackSection } from "@submigrate/schemas";
import type { Config } from "../config";
import { slugFor, type Run } from "../run";
import { sha256Hex } from "../util/hash";
import { detectSourceLanguage, isTestPath } from "./classify";
import { cloneRepo, estTokensForBytes, headSha as readHeadSha, history, isGitRepo, type HistoryResult } from "./git";
import { fillReference, frameFile, normalizeLanguage, referenceCandidates } from "./reference";
import { walkRepo, type RepoFile } from "./walk";

export const SECTION_TITLES = {
  1: "HUMAN TEST SUITE (BEHAVIORAL INTENT & PRODUCTION EDGE CASES)",
  2: "COMPLETE ORIGINAL SOURCE REPOSITORY",
  3: (k: number, n: number) => "GIT COMMIT HISTORY (git log -p, newest first; " + k + " of " + n + " commits)",
  4: (language: string) => "TARGET LANGUAGE & FRAMEWORK REFERENCE PACK (" + language + ")",
} as const;

export const END_MARKER = "=== END OF IMMUTABLE REPOSITORY ARCHIVE ===";
const NO_GIT_SHA = "no-git";
const EMPTY_BODY = "(none)\n";

export class RepoTooLargeError extends Error {
  override name = "RepoTooLargeError";
}

export interface PackRepositoryOptions {
  cfg: Config;
  input: { kind: "path" | "url"; value: string };
  target: string;
  /** Where the repo is read from. For URL input it is cloned here first (unless a clone already exists). */
  sourceDir: string;
  /** Writes outDir/prefix.txt and outDir/manifest.json. */
  outDir: string;
  budgets?: Partial<Config["budgets"]>;
  emit?: (e: EventInput) => Promise<unknown>;
  log?: (msg: string) => void;
}

export interface PackRepositoryResult {
  manifest: PackManifest;
  prefixPath: string;
  headSha: string;
  sourceLanguage: string;
  slug: string;
  estTokens: number;
}

const bytesOf = (s: string): number => Buffer.byteLength(s, "utf8");
const sectionLine = (id: number, title: string): string => "=== SECTION " + id + ": " + title + " ===\n";

function slugPart(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}

async function prepareSource(o: PackRepositoryOptions, say: (m: string) => Promise<void>): Promise<string> {
  const dir = path.resolve(o.sourceDir);
  if (o.input.kind === "path") {
    const st = await fs.promises.stat(dir).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error("input folder does not exist: " + dir);
    return dir;
  }
  if (await exists(path.join(dir, ".git"))) {
    await say("reusing existing clone in source/");
    return dir;
  }
  if (await exists(dir)) {
    const entries = await fs.promises.readdir(dir);
    if (entries.length > 0) throw new Error("clone target is not empty and is not a git repo: " + dir);
  }
  await say("cloning " + o.input.value + " (full history)…");
  await cloneRepo(o.input.value, dir);
  return dir;
}

function renderFiles(files: readonly RepoFile[]): { text: string; bytes: number } {
  if (files.length === 0) return { text: EMPTY_BODY, bytes: bytesOf(EMPTY_BODY) };
  const parts = files.map((f) => frameFile(f.path, f.content));
  const text = parts.join("");
  return { text, bytes: bytesOf(text) };
}

/** Build prefix.txt + manifest.json for a repository. Pure function of (repo contents, target, budgets, machine toolchains). */
export async function packRepository(o: PackRepositoryOptions): Promise<PackRepositoryResult> {
  const budgets = { ...o.cfg.budgets, ...(o.budgets ?? {}) };
  const say = async (message: string, level: "info" | "warn" = "info"): Promise<void> => {
    o.log?.(message);
    if (o.emit) await o.emit({ type: "log", payload: { level, message } });
  };

  const language = normalizeLanguage(o.target);
  const slug = slugFor(o.input.value);
  const sourceDir = await prepareSource(o, say);
  const git = await isGitRepo(sourceDir);
  const sha = git ? await readHeadSha(sourceDir).catch(() => NO_GIT_SHA) : NO_GIT_SHA;

  // Sections 1 + 2
  const walked = await walkRepo(sourceDir);
  const tests = walked.files.filter((f) => isTestPath(f.path));
  const sources = walked.files.filter((f) => !isTestPath(f.path));
  const sourceLanguage = detectSourceLanguage(walked.files.map((f) => f.path));
  await say("found " + tests.length + " test files and " + sources.length + " source files (" + walked.skipped.length + " skipped)");

  const header = "SUBMIGRATE ARCHIVE v1 · repo: " + slug + " @ " + sha + " · target: " + language + "\n";
  const s1Head = sectionLine(1, SECTION_TITLES[1]);
  const s2Head = sectionLine(2, SECTION_TITLES[2]);
  const s1Body = renderFiles(tests);
  const s2Body = renderFiles(sources);
  const endLine = END_MARKER + "\n";
  const capBytes = Math.min(Math.floor(budgets.totalTokens * 3.6), budgets.maxBytes);

  // header + "\n" + s1 + "\n" + s2 + "\n" + s3 + "\n" + s4 + "\n" + END
  let used = bytesOf(header) + 1 + bytesOf(s1Head) + s1Body.bytes + 1 + bytesOf(s2Head) + s2Body.bytes + 1 + 1 + 1 + bytesOf(endLine);
  if (used > capBytes) {
    throw new RepoTooLargeError(
      "repo too large for v1: tests + source are ~" + estTokensForBytes(used).toLocaleString("en-US") + " est. tokens / " + used + " bytes (budget " +
        budgets.totalTokens.toLocaleString("en-US") + " tokens, " + budgets.maxBytes + " bytes)",
    );
  }

  // Section 3
  const reserve = 512; // section 3 + 4 header lines
  let hist: HistoryResult = { text: "", commitsIncluded: 0, commitsTotal: 0, truncatedCommits: 0 };
  if (git) {
    const histBudget = Math.max(0, Math.min(budgets.historyTokens, Math.floor((capBytes - used - reserve) / 3.6)));
    await say("reading git history (budget " + histBudget.toLocaleString("en-US") + " est. tokens)…");
    hist = await history(sourceDir, histBudget);
  }
  const s3Head = sectionLine(3, SECTION_TITLES[3](hist.commitsIncluded, hist.commitsTotal));
  const s3Body = hist.text.length > 0 ? hist.text : git ? EMPTY_BODY : "(not a git repository)\n";
  const s3Bytes = bytesOf(s3Head) + bytesOf(s3Body);
  used += s3Bytes;

  // Section 4
  const s4Head = sectionLine(4, SECTION_TITLES[4](language));
  used += bytesOf(s4Head);
  const refRoom = Math.max(0, capBytes - used - bytesOf(EMPTY_BODY));
  const cands = await referenceCandidates(language);
  for (const n of cands.notes) await say("reference: " + n, "warn");
  const ref = await fillReference(cands.candidates, Math.floor(refRoom / 3.6), refRoom);
  const s4Body = ref.files.length > 0 ? ref.files.map((f) => frameFile(f.path, f.content)).join("") : EMPTY_BODY;

  // Assemble (array of chunks + one join)
  const chunks: string[] = [header, "\n", s1Head, s1Body.text, "\n", s2Head, s2Body.text, "\n", s3Head, s3Body, "\n", s4Head, s4Body, "\n", endLine];
  const prefix = chunks.join("");
  const bytes = bytesOf(prefix);
  const estTokens = estTokensForBytes(bytes);
  const prefixSha256 = sha256Hex(prefix);
  const cacheKey = "submigrate-" + slug + "-" + slugPart(language) + "-" + prefixSha256.slice(0, 12);

  const sec = (id: 1 | 2 | 3 | 4, title: string, files: number, b: number, truncated: boolean, note?: string): PackSection =>
    note ? { id, title, files, bytes: b, estTokens: estTokensForBytes(b), truncated, note } : { id, title, files, bytes: b, estTokens: estTokensForBytes(b), truncated };
  const histNote = !git
    ? "not a git repository"
    : hist.commitsIncluded + " of " + hist.commitsTotal + " commits" + (hist.truncatedCommits > 0 ? "; " + hist.truncatedCommits + " commit diffs truncated at 40K est. tokens" : "");
  const sections: PackSection[] = [
    sec(1, SECTION_TITLES[1], tests.length, bytesOf(s1Head) + s1Body.bytes, false),
    sec(2, SECTION_TITLES[2], sources.length, bytesOf(s2Head) + s2Body.bytes, false, walked.skipped.length > 0 ? walked.skipped.length + " paths skipped (see skipped)" : undefined),
    sec(3, SECTION_TITLES[3](hist.commitsIncluded, hist.commitsTotal), hist.commitsIncluded, s3Bytes, hist.commitsIncluded < hist.commitsTotal || hist.truncatedCommits > 0, histNote),
    sec(4, SECTION_TITLES[4](language), ref.files.length, bytesOf(s4Head) + bytesOf(s4Body), ref.truncated, cands.notes.length > 0 ? cands.notes.join("; ") : undefined),
  ];

  const manifest = PackManifest.parse({
    cacheKey,
    prefixSha256,
    bytes,
    estTokens,
    sections,
    files: [
      ...tests.map((f) => ({ section: 1 as const, path: f.path, bytes: f.bytes, estTokens: estTokensForBytes(f.bytes) })),
      ...sources.map((f) => ({ section: 2 as const, path: f.path, bytes: f.bytes, estTokens: estTokensForBytes(f.bytes) })),
      ...ref.files.map((f) => ({ section: 4 as const, path: f.path, bytes: f.bytes, estTokens: estTokensForBytes(f.bytes) })),
    ],
    skipped: walked.skipped,
    git: {
      commitsIncluded: hist.commitsIncluded,
      commitsTotal: hist.commitsTotal,
      ...(hist.newest ? { newestIncluded: hist.newest } : {}),
      ...(hist.oldest ? { oldestIncluded: hist.oldest } : {}),
    },
    reference: ref.stats,
    overBudget: estTokens > budgets.totalTokens || bytes > budgets.maxBytes,
  });

  const outDir = path.resolve(o.outDir);
  await fs.promises.mkdir(outDir, { recursive: true });
  const prefixPath = path.join(outDir, "prefix.txt");
  await fs.promises.writeFile(prefixPath, prefix, "utf8");
  await fs.promises.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await say("packed " + estTokens.toLocaleString("en-US") + " est. tokens · " + bytes.toLocaleString("en-US") + " bytes · key " + cacheKey);

  return { manifest, prefixPath, headSha: sha, sourceLanguage, slug, estTokens };
}

/** Stage 0 on a run: pack into runs/<id>/pack and record the results in run.json. */
export async function pack(run: Run): Promise<PackManifest> {
  await run.setStage("pack", "running");
  try {
    const r = await packRepository({
      cfg: run.cfg,
      input: { kind: run.state.input.kind, value: run.state.input.value },
      target: run.state.target.language,
      sourceDir: run.state.input.sourceDir,
      outDir: run.path("pack"),
      emit: (e) => run.events.emit(e),
    });
    run.state.cacheKey = r.manifest.cacheKey;
    run.state.input.headSha = r.headSha;
    run.state.sourceLanguage = r.sourceLanguage;
    await run.save();
    await run.events.emit({
      type: "context_packed",
      payload: {
        cacheKey: r.manifest.cacheKey,
        estTokens: r.manifest.estTokens,
        bytes: r.manifest.bytes,
        sections: r.manifest.sections.map((s) => ({ id: s.id, title: s.title, estTokens: s.estTokens, files: s.files })),
      },
    });
    await run.setStage("pack", "done");
    return r.manifest;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    try {
      await run.events.emit({ type: "error", payload: { stage: "pack", message } });
      await run.setStage("pack", "failed", message);
    } catch {
      // keep the original error
    }
    throw e;
  }
}
