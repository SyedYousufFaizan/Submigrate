// Worker tools (SPEC §10.4): read_file, write_file, list_files, query_global_oracle.
// Inputs are validated with zod; paths go through safeJoin plus a symlink check; transcripts land in workers/<moduleId>.jsonl.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { askOracle, OracleLimitError, type OracleSavant } from "../../pipeline/oracle";
import type { Run } from "../../run";
import { isInside, safeJoin } from "../../util/paths";
import type { ToolDef, ToolHandler } from "./types";

export const READ_LIMIT_BYTES = 60 * 1024;
export const WRITE_LIMIT_BYTES = 1024 * 1024;
export const LIST_LIMIT = 500;
const TRANSCRIPT_RESULT_CHARS = 4_000;
const SKIP_DIRS = new Set([".git", "node_modules", "target", ".venv", "__pycache__", "vendor"]);

export const NOT_ALLOWED_MESSAGE = "not allowed — ask the oracle or mention it in your final message";

const ReadInput = z.object({ path: z.string().min(1) }).strict();
const WriteInput = z.object({ path: z.string().min(1), content: z.string() }).strict();
const ListInput = z.object({ dir: z.string() }).strict();
const OracleInput = z.object({ question: z.string().trim().min(3) }).strict();

function def(name: string, description: string, properties: Record<string, unknown>, schema: z.ZodType): ToolDef {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
    parse: (input) => {
      const r = schema.safeParse(input);
      if (r.success) return { ok: true, value: r.data };
      return { ok: false, error: r.error.issues.map((i) => (i.path.length ? i.path.join(".") + ": " : "") + i.message).join("; ") };
    },
  };
}

/** The four tool definitions (provider-neutral). */
export function workerToolDefs(): ToolDef[] {
  return [
    def(
      "read_file",
      "Read a file. Paths are relative to the workspace; start the path with source/ to read an original source file. Returns at most 60 KB.",
      { path: { type: "string", description: "Relative path, e.g. src/util.go or source/lib/util.py" } },
      ReadInput,
    ),
    def(
      "write_file",
      "Write a WHOLE file (no partial edits). Only the paths listed under 'You may write' in your work order are allowed.",
      {
        path: { type: "string", description: "Relative workspace path from 'You may write'" },
        content: { type: "string", description: "The complete new file content" },
      },
      WriteInput,
    ),
    def(
      "list_files",
      "List files in a workspace directory (recursive). Start with source/ to list the original repository.",
      { dir: { type: "string", description: "Directory relative to the workspace; use \".\" for the workspace root" } },
      ListInput,
    ),
    def(
      "query_global_oracle",
      "Ask the whole-repository oracle (original source, all tests, full git history). Use it for behavior outside your file. Limited number of questions per attempt.",
      { question: { type: "string", description: "A specific question; name functions, files or tests" } },
      OracleInput,
    ),
  ];
}

export interface WorkerToolContext {
  run: Run;
  moduleId: string;
  /** The only files write_file may touch, relative to the workspace (SPEC §8.9 allowedWritePaths). */
  allowedWritePaths: readonly string[];
  /** One id per worker attempt (e.g. "<moduleId>#1"): the oracle cap is counted per id. Default: moduleId. */
  workerId?: string;
  /** A SavantSession (preferred: records calls and totals) or a bare SavantClient. */
  savant: OracleSavant;
}

function normRel(p: string): string {
  const n = path.posix.normalize(p.trim().replace(/^(\.\/)+/, ""));
  return n === "." ? "" : n;
}

const SOURCE_PREFIX = "source/";

/** Where a model-supplied path lives: the workspace, or the original repo for source/…. Throws on anything unsafe. */
async function resolveSafe(run: Run, rel: string): Promise<{ full: string; root: string; rel: string }> {
  const r = normRel(rel);
  const isSource = r === "source" || r.startsWith(SOURCE_PREFIX);
  const root = isSource ? run.state.input.sourceDir : run.path("workspace");
  const inner = isSource ? r.slice(SOURCE_PREFIX.length) : r;
  const full = inner === "" ? path.resolve(root) : safeJoin(root, inner); // "" = the root itself (list_files)
  if (inner.split("/").some((s) => s === ".git" || s === ".env")) throw new Error("path not available: " + rel);
  // Refuse symlinks that point outside the root: check the deepest existing ancestor.
  const realRoot = await fs.promises.realpath(root).catch(() => path.resolve(root));
  let probe = full;
  for (;;) {
    try {
      const real = await fs.promises.realpath(probe);
      if (!isInside(realRoot, real)) throw new Error("path escapes its folder through a symlink: " + rel);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const up = path.dirname(probe);
      if (up === probe) break;
      probe = up;
    }
  }
  return { full, root, rel: r };
}

async function listRecursive(root: string, dir: string, out: string[], prefix: string): Promise<void> {
  if (out.length > LIST_LIMIT) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const rel = prefix + e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) await listRecursive(root, path.join(dir, e.name), out, rel + "/");
    } else if (e.isFile()) {
      out.push(rel);
    }
    if (out.length > LIST_LIMIT) return;
  }
}

export function workerTranscriptPath(run: Run, moduleId: string): string {
  return run.path("workers", moduleId + ".jsonl");
}

/** Append one JSON line to workers/<moduleId>.jsonl. Never throws: a transcript must not break a worker. */
export async function appendTranscript(run: Run, moduleId: string, entry: Record<string, unknown>): Promise<void> {
  try {
    const file = workerTranscriptPath(run, moduleId);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.appendFile(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n", "utf8");
  } catch {
    // ignore
  }
}

export interface WorkerToolbox {
  tools: ToolDef[];
  /** Pass as WorkerSendOptions.onTool. */
  onTool: ToolHandler;
  /** Pass as WorkerSendOptions.onMessage to record the provider-native messages in the transcript. */
  onMessage: (message: unknown) => void;
  /** Free-form transcript line (e.g. a fix-turn marker: { kind: "turn", text }). */
  note: (entry: Record<string, unknown>) => Promise<void>;
  /** Wait until every queued transcript line is on disk (call at the end of a turn). */
  flush: () => Promise<void>;
  /** Files written so far, in order, without duplicates. */
  written: () => string[];
}

export function createWorkerToolbox(ctx: WorkerToolContext): WorkerToolbox {
  const allowed = new Set(ctx.allowedWritePaths.map(normRel));
  const written: string[] = [];
  let pending: Promise<unknown> = Promise.resolve();
  const note = (entry: Record<string, unknown>): Promise<void> => {
    const job = pending.then(() => appendTranscript(ctx.run, ctx.moduleId, entry));
    pending = job;
    return job;
  };

  async function handle(name: string, input: unknown): Promise<{ content: string; isError?: boolean }> {
    switch (name) {
      case "read_file": {
        const { path: p } = ReadInput.parse(input);
        const { full } = await resolveSafe(ctx.run, p);
        let st: fs.Stats;
        try {
          st = await fs.promises.stat(full);
        } catch {
          return { content: "no such file: " + p, isError: true };
        }
        if (st.isDirectory()) return { content: p + " is a directory — use list_files", isError: true };
        const fh = await fs.promises.open(full, "r");
        try {
          const len = Math.min(st.size, READ_LIMIT_BYTES);
          const buf = Buffer.alloc(len);
          await fh.read(buf, 0, len, 0);
          let text = buf.toString("utf8");
          if (st.size > READ_LIMIT_BYTES) text += "\n[truncated: file is " + st.size + " bytes, showing the first " + READ_LIMIT_BYTES + "]";
          return { content: text };
        } finally {
          await fh.close();
        }
      }
      case "write_file": {
        const { path: p, content } = WriteInput.parse(input);
        const rel = normRel(p);
        if (!allowed.has(rel)) {
          return { content: "write to " + p + " is " + NOT_ALLOWED_MESSAGE + ". You may write: " + [...allowed].join(", "), isError: true };
        }
        if (content.trim() === "") return { content: "refusing to write an empty file — send the complete content", isError: true };
        if (Buffer.byteLength(content, "utf8") > WRITE_LIMIT_BYTES) return { content: "file is too large (max 1 MB)", isError: true };
        const { full } = await resolveSafe(ctx.run, rel);
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        await fs.promises.writeFile(full, content.endsWith("\n") ? content : content + "\n", "utf8");
        if (!written.includes(rel)) written.push(rel);
        await ctx.run.events.emit({ type: "files_written", payload: { by: "worker", moduleId: ctx.moduleId, paths: [rel] } });
        return { content: "wrote " + rel + " (" + Buffer.byteLength(content, "utf8") + " bytes)" };
      }
      case "list_files": {
        const { dir } = ListInput.parse(input);
        const r = normRel(dir);
        const { full, rel } = await resolveSafe(ctx.run, r === "" ? "." : r);
        const out: string[] = [];
        await listRecursive(full, full, out, rel === "" ? "" : rel + "/");
        if (out.length === 0) return { content: "(no files in " + (rel || ".") + ")" };
        const shown = out.slice(0, LIST_LIMIT);
        return { content: shown.join("\n") + (out.length > LIST_LIMIT ? "\n[list cut at " + LIST_LIMIT + " files]" : "") };
      }
      case "query_global_oracle": {
        const { question } = OracleInput.parse(input);
        try {
          const a = await askOracle(ctx.run, ctx.savant, question, {
            purpose: "oracle",
            moduleId: ctx.moduleId,
            workerId: ctx.workerId ?? ctx.moduleId,
          });
          return { content: a.answer };
        } catch (e) {
          if (e instanceof OracleLimitError) {
            return { content: e.message + ". Decide from your work order and the original source (read_file source/…).", isError: true };
          }
          throw e;
        }
      }
      default:
        return { content: "unknown tool: " + name, isError: true };
    }
  }

  const onTool: ToolHandler = async (name, input) => {
    const t0 = Date.now();
    let result: { content: string; isError?: boolean };
    try {
      result = await handle(name, input);
    } catch (e) {
      result = { content: (e instanceof Error ? e.message : String(e)), isError: true };
    }
    const shown = result.content.length > TRANSCRIPT_RESULT_CHARS ? result.content.slice(0, TRANSCRIPT_RESULT_CHARS) + "…" : result.content;
    void note({ kind: "tool", name, input, isError: result.isError === true, result: shown, ms: Date.now() - t0 });
    return result;
  };

  return {
    tools: workerToolDefs(),
    onTool,
    onMessage: (message) => void note({ kind: "message", message }),
    note,
    flush: async () => void (await pending),
    written: () => [...written],
  };
}
