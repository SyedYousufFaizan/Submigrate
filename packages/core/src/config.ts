// Config (SPEC §8.1, §19). Only apps read process.env; they pass it here.
import type { ClaudeEffort, WorkerSpec } from "@submigrate/schemas";

export interface Secrets {
  subqApiKey?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
}

export interface Config {
  runsDir: string;
  subq: { baseURL: string; model: string; inputTPM: number; maxConcurrent: number; stream: boolean };
  worker: WorkerSpec;
  workerConcurrency: number;
  budgets: { totalTokens: number; historyTokens: number; maxBytes: number };
  limits: {
    buildTimeoutMs: number;
    testTimeoutMs: number;
    oracleTimeoutMs: number;
    maxOracleCallsPerWorker: number;
    maxOracleCallsPerRun: number;
    maxRunUsd: number;
  };
  prices: {
    savant: { input: number; cachedInput: number; output: number };
    workers: Record<string, { input: number; output: number }>;
  };
  /** In memory only (non-enumerable). Never serialize, log, or pass to child processes. */
  readonly secrets: Secrets;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

type Env = Record<string, string | undefined>;
const MiB = 1024 * 1024;
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

function str(env: Env, key: string, def?: string): string | undefined {
  const v = env[key]?.trim();
  return v ? v : def;
}

function num(env: Env, key: string, def: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return def;
  const v = Number(raw.replace(/_/g, ""));
  if (!Number.isFinite(v) || v < 0) throw new ConfigError(key + " must be a non-negative number");
  return v;
}

function bool(env: Env, key: string, def: boolean): boolean {
  const v = env[key]?.trim().toLowerCase();
  if (!v) return def;
  return !["0", "false", "no", "off"].includes(v);
}

export function pickWorker(env: Env): WorkerSpec {
  const want = (str(env, "SUBMIGRATE_WORKER", "auto") ?? "auto").toLowerCase();
  const claude = (): WorkerSpec => {
    const effort = str(env, "CLAUDE_EFFORT", "high")!;
    if (!(CLAUDE_EFFORTS as readonly string[]).includes(effort)) {
      throw new ConfigError("CLAUDE_EFFORT must be one of " + CLAUDE_EFFORTS.join(", "));
    }
    return { kind: "claude", model: str(env, "CLAUDE_MODEL", "claude-opus-5-5")!, effort: effort as ClaudeEffort };
  };
  const openai = (): WorkerSpec => {
    const model = str(env, "OPENAI_MODEL");
    if (!model) throw new ConfigError("OPENAI_MODEL is required for the openai worker");
    const baseURL = str(env, "OPENAI_BASE_URL");
    return baseURL ? { kind: "openai", model, baseURL } : { kind: "openai", model };
  };
  const gemini = (): WorkerSpec => {
    const model = str(env, "GEMINI_MODEL");
    if (!model) throw new ConfigError("GEMINI_MODEL is required for the gemini worker");
    return { kind: "gemini", model };
  };
  switch (want) {
    case "claude":
      return claude();
    case "openai":
      return openai();
    case "gemini":
      return gemini();
    case "savant-low":
      return { kind: "savant-low" };
    case "savant":
      return { kind: "savant" };
    case "auto":
      if (str(env, "ANTHROPIC_API_KEY")) return claude();
      if (str(env, "OPENAI_API_KEY") && str(env, "OPENAI_MODEL")) return openai();
      if (str(env, "GEMINI_API_KEY") && str(env, "GEMINI_MODEL")) return gemini();
      return { kind: "savant" };
    default:
      throw new ConfigError("SUBMIGRATE_WORKER must be auto, claude, openai, gemini, savant or savant-low");
  }
}

/** `--worker kind[:model]` → WorkerSpec (shared by the CLI's `run --worker` and the TUI's `/migrate --worker`). Throws ConfigError on an unknown kind or a missing model. */
export function parseWorker(spec: string, current: WorkerSpec): WorkerSpec {
  const i = spec.indexOf(":");
  const kind = (i < 0 ? spec : spec.slice(0, i)).trim().toLowerCase();
  const model = i < 0 ? "" : spec.slice(i + 1).trim();
  switch (kind) {
    case "claude":
      return { kind: "claude", model: model || "claude-opus-5-5", effort: current.kind === "claude" ? current.effort : "high" };
    case "openai": {
      if (!model) throw new ConfigError("--worker openai needs a model: --worker openai:<model>");
      return current.kind === "openai" && current.baseURL ? { kind: "openai", model, baseURL: current.baseURL } : { kind: "openai", model };
    }
    case "gemini":
      if (!model) throw new ConfigError("--worker gemini needs a model: --worker gemini:<model>");
      return { kind: "gemini", model };
    case "savant-low":
      return { kind: "savant-low" };
    case "savant":
      return { kind: "savant" };
    default:
      throw new ConfigError("unknown worker '" + kind + "' (use claude[:model], openai:<model>, gemini:<model>, savant or savant-low)");
  }
}

export function workerLabel(w: WorkerSpec): string {
  return w.kind === "savant-low" || w.kind === "savant" ? w.kind : w.kind + ":" + w.model;
}

export function loadConfig(env: Env): Config {
  const base = {
    runsDir: str(env, "SUBMIGRATE_RUNS_DIR", "./runs")!,
    subq: {
      baseURL: str(env, "SUBQ_BASE_URL", "https://api.subq.ai/v1")!,
      model: str(env, "SUBQ_MODEL", "subq-savant-1.4")!,
      inputTPM: num(env, "SUBQ_INPUT_TPM", 5_000_000),
      maxConcurrent: Math.max(1, Math.floor(num(env, "SUBQ_MAX_CONCURRENT", 1))),
      stream: bool(env, "SUBQ_STREAM", true),
    },
    worker: pickWorker(env),
    workerConcurrency: Math.max(1, Math.floor(num(env, "SUBMIGRATE_WORKER_CONCURRENCY", 4))),
    budgets: {
      totalTokens: num(env, "SUBMIGRATE_BUDGET_TOKENS", 2_400_000),
      historyTokens: num(env, "SUBMIGRATE_HISTORY_TOKENS", 900_000),
      maxBytes: 20 * MiB,
    },
    limits: {
      buildTimeoutMs: 180_000,
      testTimeoutMs: 300_000,
      oracleTimeoutMs: 120_000,
      maxOracleCallsPerWorker: 3,
      maxOracleCallsPerRun: 40,
      maxRunUsd: num(env, "SUBMIGRATE_MAX_RUN_USD", 10),
    },
    prices: {
      savant: { input: 0.1, cachedInput: 0.01, output: 0.5 },
      workers: {
        "claude-opus-5-5": { input: 4, output: 20 },
        "claude-sonnet-5-5": { input: 2, output: 10 },
        "claude-haiku-5-5": { input: 0.1, output: 0.5 },
        "subq-savant-1.4": { input: 0.1, output: 0.5 },
      },
    },
  };
  const secrets: Secrets = {
    subqApiKey: str(env, "SUBQ_API_KEY") ?? str(env, "SUBQ_SAVANT_API_KEY"),
    anthropicApiKey: str(env, "ANTHROPIC_API_KEY"),
    openaiApiKey: str(env, "OPENAI_API_KEY"),
    geminiApiKey: str(env, "GEMINI_API_KEY"),
  };
  Object.defineProperty(base, "secrets", { value: secrets, enumerable: false, writable: false });
  return base as unknown as Config;
}

export function requireSubqKey(cfg: Config): string {
  const k = cfg.secrets.subqApiKey;
  if (!k) throw new ConfigError("SUBQ_API_KEY is not set (add it to .env)");
  return k;
}
