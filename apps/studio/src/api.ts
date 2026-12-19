// Thin fetch helpers for the SubMigrate server (SPEC §16). Browser code: imports only @submigrate/schemas types.
import type {
  DetectedToolchain,
  EquivalenceReport,
  FeatureIR,
  OracleAnswer,
  RunSummary,
  Vector,
  WorkerSpec,
} from "@submigrate/schemas";

export class ApiError extends Error {
  override name = "ApiError";
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.ok) return res;
  let code = "http_error";
  let message = res.status + " " + res.statusText;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body.error?.code) code = body.error.code;
    if (body.error?.message) message = body.error.message;
  } catch {
    // not JSON
  }
  throw new ApiError(res.status, code, message);
}

const enc = encodeURIComponent;
const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export type Side = "source" | "target";

export interface WorkerOption {
  kind: "claude" | "openai" | "gemini" | "savant" | "savant-low";
  label: string;
  available: boolean;
  model: string | null;
  models: string[];
}
export interface WorkersInfo {
  default: WorkerSpec;
  defaultLabel: string;
  concurrency: number;
  workers: WorkerOption[];
}
export interface TreeInfo {
  side: Side;
  files: { path: string; bytes: number }[];
  truncated: boolean;
}
export interface StartRunBody {
  input: string;
  to: string;
  framework?: string;
  worker?: WorkerSpec;
  review?: boolean;
}

export const api = {
  runs: async (): Promise<RunSummary[]> => (await request("/api/runs")).json() as Promise<RunSummary[]>,
  ir: async (id: string): Promise<{ ir: FeatureIR; vectors: Vector[] }> =>
    (await request("/api/runs/" + enc(id) + "/ir")).json() as Promise<{ ir: FeatureIR; vectors: Vector[] }>,
  report: async (id: string): Promise<EquivalenceReport> =>
    (await request("/api/runs/" + enc(id) + "/report")).json() as Promise<EquivalenceReport>,
  tree: async (id: string, side: Side): Promise<TreeInfo> =>
    (await request("/api/runs/" + enc(id) + "/tree?side=" + side)).json() as Promise<TreeInfo>,
  file: async (id: string, side: Side, path: string): Promise<string> =>
    (await request("/api/runs/" + enc(id) + "/file?side=" + side + "&path=" + enc(path))).text(),
  toolchains: async (): Promise<DetectedToolchain[]> => (await request("/api/toolchains")).json() as Promise<DetectedToolchain[]>,
  workers: async (): Promise<WorkersInfo> => (await request("/api/workers")).json() as Promise<WorkersInfo>,
  ask: async (id: string, question: string): Promise<OracleAnswer> =>
    (await request("/api/runs/" + enc(id) + "/oracle", jsonInit("POST", { question }))).json() as Promise<OracleAnswer>,
  startRun: async (body: StartRunBody): Promise<{ runId: string }> =>
    (await request("/api/runs", jsonInit("POST", body))).json() as Promise<{ runId: string }>,
};
