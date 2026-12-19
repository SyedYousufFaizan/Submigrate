import type { Config } from "@submigrate/core/config";
import type { Run } from "@submigrate/core/run";
import type { OracleAnswer, WorkerSpec } from "@submigrate/schemas";

/** Body of POST /api/runs (SPEC §16), already validated. */
export interface StartRunRequest {
  input: string;
  to: string;
  framework?: string;
  worker?: WorkerSpec;
  review?: boolean;
}

/**
 * Actions that need the pipeline. The server owns HTTP, the integrator owns what these do:
 * wire them to core's createRun/runPipeline/askOracle in apps/cli/src/commands/studio.ts.
 * A missing hook answers 501 "not_implemented" so the Studio can say so politely.
 */
export interface ServerHooks {
  /** Create the run folder, start the pipeline in the background and return the Run (its EventBus feeds SSE live). */
  startRun?(req: StartRunRequest): Promise<Run>;
  /** Resume a run from its first unfinished stage (runs in the background). */
  resumeRun?(run: Run): Promise<void>;
  /** Ask Savant a question about the packed repo; must emit oracle_query/oracle_answer events. */
  askOracle?(run: Run, q: { question: string }): Promise<OracleAnswer>;
  /** Re-run the verify stage (runs in the background). */
  verifyRun?(run: Run): Promise<void>;
}

export interface AppOptions {
  cfg: Config;
  /** Variable NAMES that are not secrets (CLAUDE_MODEL, OPENAI_MODEL, GEMINI_MODEL) so /api/workers can list models. */
  env?: Record<string, string | undefined>;
  /** Folder with the built Studio (default: apps/studio/dist next to this package). */
  studioDist?: string;
  hooks?: ServerHooks;
  /** How often events.jsonl is checked for runs this server did not start (default 500 ms). */
  pollMs?: number;
  /** SSE comment heartbeat interval (default 15 s). */
  heartbeatMs?: number;
}

export interface ServerOptions extends AppOptions {
  /** 0 picks a free port. Default 8765. The server always binds 127.0.0.1. */
  port?: number;
}

export interface RunningServer {
  readonly hostname: "127.0.0.1";
  readonly port: number;
  readonly url: string;
  /** Tell the server about a run it started itself, so SSE uses its in-memory EventBus instead of tailing the file. */
  registerRun(run: Run): void;
  stop(): Promise<void>;
}
