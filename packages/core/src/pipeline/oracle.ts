// Global oracle (SPEC §8.1, §9.5, §10.4): a warm Savant call that reuses the run's packed prefix.
import fs from "node:fs";
import { FeatureIR, PackManifest, type OracleAnswer } from "@submigrate/schemas";
import { chatTask, oracleTask, type QaPair } from "../llm/prompts-lower";
import { estimateTokens, type SavantClient, type SavantPrefix } from "../providers/savant";
import type { Run } from "../run";
import type { SavantSession } from "./savant-session";

export const ORACLE_MAX_TOKENS = 8_000;

/**
 * What askOracle talks to: a bare SavantClient (the packed prefix is loaded from the run folder) or a SavantSession
 * (pipeline/savant-session.ts — it already holds the prefix and also writes calls/NNN-*.json, savant_call and totals).
 */
export type OracleSavant = Pick<SavantClient, "call"> | SavantSession;

function isSession(s: OracleSavant): s is SavantSession {
  return "prefix" in s;
}

export class OracleLimitError extends Error {
  override name = "OracleLimitError";
}

export interface AskOracleOptions {
  /** 'oracle' = a worker asks (capped); 'chat' = a human asks (not capped). */
  purpose: "oracle" | "chat";
  /**
   * Who is asking, for the per-worker cap. Use one id per worker attempt, e.g. "<moduleId>#1"
   * (SPEC §10.4: max 3 per worker attempt). Defaults to the module id.
   */
  workerId?: string;
  /** Module the question is about. Defaults to workerId up to the first "#". Required for purpose "oracle". */
  moduleId?: string;
}

interface RunOracleState {
  /** Next question number. */
  next: number;
  /** Worker questions asked in this run (all attempts). */
  workerTotal: number;
  perWorker: Map<string, number>;
}

const states = new WeakMap<Run, Promise<RunOracleState>>();
const prefixes = new WeakMap<Run, Promise<SavantPrefix>>();

/** Starts from the oracle_query events already in events.jsonl, so caps and ids survive a resume. */
function stateFor(run: Run): Promise<RunOracleState> {
  let p = states.get(run);
  if (!p) {
    p = (async () => {
      const events = await run.events.readAll();
      let next = 1;
      let workerTotal = 0;
      for (const e of events) {
        if (e.type !== "oracle_query") continue;
        next++;
        if (e.payload.asker === "worker") workerTotal++;
      }
      return { next, workerTotal, perWorker: new Map<string, number>() };
    })();
    states.set(run, p);
  }
  return p;
}

/** The run's packed archive: pack/prefix.txt plus the cache key recorded by the packer. Read once per Run object. */
export function loadRunPrefix(run: Run): Promise<SavantPrefix> {
  let p = prefixes.get(run);
  if (!p) {
    p = (async () => {
      let text: string;
      try {
        text = await fs.promises.readFile(run.path("pack", "prefix.txt"), "utf8");
      } catch {
        throw new Error("no packed archive for this run (pack/prefix.txt missing) — run the pack stage first");
      }
      let manifest: PackManifest | undefined;
      try {
        manifest = PackManifest.parse(JSON.parse(await fs.promises.readFile(run.path("pack", "manifest.json"), "utf8")));
      } catch {
        manifest = undefined;
      }
      const cacheKey = run.state.cacheKey ?? manifest?.cacheKey;
      if (!cacheKey) throw new Error("no cache key for this run (pack stage incomplete)");
      return { text, estTokens: manifest?.estTokens ?? estimateTokens(text), cacheKey };
    })();
    p.catch(() => prefixes.delete(run)); // don't cache a failure
    prefixes.set(run, p);
  }
  return p;
}

async function moduleTargetPath(run: Run, moduleId: string): Promise<string | undefined> {
  try {
    const ir = FeatureIR.parse(JSON.parse(await fs.promises.readFile(run.path("ir", "feature_ir.json"), "utf8")));
    return ir.modules.find((m) => m.id === moduleId)?.targetPath;
  } catch {
    return undefined;
  }
}

/** The last human Q&A pairs, oldest first. */
async function chatHistory(run: Run, max: number): Promise<QaPair[]> {
  const events = await run.events.readAll();
  const asked = new Map<string, string>();
  const pairs: QaPair[] = [];
  for (const e of events) {
    if (e.type === "oracle_query" && e.payload.asker === "user") asked.set(e.payload.qid, e.payload.question);
    else if (e.type === "oracle_answer") {
      const q = asked.get(e.payload.qid);
      if (q !== undefined) pairs.push({ question: q, answer: e.payload.answer });
    }
  }
  return pairs.slice(-max);
}

/**
 * Ask the whole-repository oracle. Warm Savant call (same prefix + cache key as LIFT), effort low, 8000 max tokens.
 * Emits oracle_query then oracle_answer. Worker questions are capped per worker attempt and per run (OracleLimitError).
 * With a bare SavantClient, its onRecord hook is what writes calls/NNN-*.json; a SavantSession does all the bookkeeping itself.
 */
export async function askOracle(
  run: Run,
  savant: OracleSavant,
  question: string,
  opts: AskOracleOptions,
): Promise<OracleAnswer> {
  const q = question.trim();
  if (!q) throw new Error("the question is empty");
  const moduleId = opts.moduleId ?? opts.workerId?.split("#")[0];
  if (opts.purpose === "oracle" && !moduleId) throw new Error("a worker question needs a moduleId or workerId");
  const prefix = isSession(savant) ? savant.prefix : await loadRunPrefix(run);
  const st = await stateFor(run);

  // Everything from here to the first await is synchronous: concurrent workers can't slip past the caps.
  if (opts.purpose === "oracle") {
    const key = opts.workerId ?? moduleId!;
    const used = st.perWorker.get(key) ?? 0;
    const { maxOracleCallsPerWorker: perWorker, maxOracleCallsPerRun: perRun } = run.cfg.limits;
    if (used >= perWorker) throw new OracleLimitError("oracle limit reached: " + perWorker + " questions per worker attempt");
    if (st.workerTotal >= perRun) throw new OracleLimitError("oracle limit reached: " + perRun + " worker questions per run");
    st.perWorker.set(key, used + 1);
    st.workerTotal++;
  }
  const qid = "q" + String(st.next++).padStart(3, "0");

  const asker = opts.purpose === "chat" ? "user" : "worker";
  const targetLanguage = run.state.target.language;
  let taskText: string;
  if (opts.purpose === "chat") {
    taskText = chatTask({ question: q, history: await chatHistory(run, 6) });
  } else {
    const targetPath = await moduleTargetPath(run, moduleId!);
    taskText = oracleTask({ moduleId: moduleId!, ...(targetPath ? { targetPath } : {}), targetLanguage, question: q });
  }

  await run.events.emit({
    type: "oracle_query",
    payload: { qid, asker, ...(moduleId ? { moduleId } : {}), question: q },
  });
  let result;
  try {
    result = isSession(savant)
      ? await savant.call(opts.purpose, taskText, { effort: "low", maxTokens: ORACLE_MAX_TOKENS })
      : await savant.call({ purpose: opts.purpose, prefix, taskText, effort: "low", maxTokens: ORACLE_MAX_TOKENS });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await run.events.emit({ type: "log", payload: { level: "warn", message: "oracle question " + qid + " failed: " + message } });
    throw err;
  }
  const rec = result.record;
  const answer = result.text.trim() || "(the oracle returned no text — rephrase the question)";
  const out: OracleAnswer = {
    qid,
    answer,
    usage: rec.usage,
    costUsd: rec.costUsd,
    ttftMs: rec.ttftMs,
    durationMs: rec.durationMs,
  };
  await run.events.emit({
    type: "oracle_answer",
    payload: {
      qid,
      answer,
      promptTokens: rec.usage?.promptTokens ?? 0,
      cachedTokens: rec.usage?.cachedTokens ?? 0,
      costUsd: rec.costUsd,
      ttftMs: rec.ttftMs,
      durationMs: rec.durationMs,
    },
  });
  return out;
}
