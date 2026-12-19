// Worker factory (SPEC §10, D6).
import type { Config } from "../../config";
import type { RateLimiter } from "../ratelimit";
import { ClaudeWorker } from "./claude";
import { OpenAICompatWorker } from "./openai";
import type { WorkerClient } from "./types";

export type { ToolDef, ToolHandler, WorkerClient, WorkerConversation, WorkerSendOptions, WorkerSendResult } from "./types";
export { ClaudeWorker } from "./claude";
export { OpenAICompatWorker, GEMINI_BASE_URL } from "./openai";

export function createWorker(cfg: Config, opts: { fetch?: typeof fetch; limiter?: RateLimiter } = {}): WorkerClient {
  switch (cfg.worker.kind) {
    case "claude":
      return new ClaudeWorker(cfg);
    case "openai":
    case "gemini":
    case "savant-low":
      return new OpenAICompatWorker(cfg, opts);
    case "savant": {
      // The savant worker needs no tool loop (lower calls Savant directly); for tool-loop callers such as ping, behave as savant-low.
      const low = Object.create(cfg) as Config;
      Object.defineProperty(low, "worker", { value: { kind: "savant-low" }, enumerable: true });
      return new OpenAICompatWorker(low, opts);
    }
  }
}
