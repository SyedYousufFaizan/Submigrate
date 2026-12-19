// The Hono app (SPEC §16). createApp() has no sockets, so tests can call app.request() directly.
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { workerLabel, type Config } from "@submigrate/core/config";
import { listRuns, openRun, type Run } from "@submigrate/core/run";
import { detectToolchains } from "@submigrate/core/toolchain/detect";
import { redactError } from "@submigrate/core/util/redact";
import { EquivalenceReport, FeatureIR, RunState, Vector, WorkerSpec, type DetectedToolchain, type RunEvent } from "@submigrate/schemas";
import pkg from "../package.json";
import { HttpError, errorBody } from "./errors";
import { listTree, parseSide, readSideFile, sideRoot } from "./files";
import { followBus, replayEvents, tailEvents } from "./follow";
import { eventMessage, sseResponse, type SseMessage } from "./sse";
import { DEFAULT_STUDIO_DIST, serveStudio } from "./static";
import type { AppOptions, StartRunRequest } from "./types";

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function nonNegInt(raw: string | null | undefined): number | undefined {
  if (raw === undefined || raw === null || !/^\d{1,15}$/.test(raw.trim())) return undefined;
  return Number(raw);
}

async function* toMessages(events: AsyncIterable<RunEvent>): AsyncGenerator<SseMessage> {
  for await (const e of events) yield eventMessage(e);
}

async function readJsonFile(file: string): Promise<unknown | undefined> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(422, "invalid_json_file", path.basename(file) + " is not valid JSON");
  }
}

export interface AppControl {
  /** The port the server really listens on (needed by the Origin/Host check). */
  port: () => number;
}

export interface CreatedApp {
  app: Hono;
  registerRun(run: Run): void;
}

export function createApp(opts: AppOptions, ctl: AppControl = { port: () => 0 }): CreatedApp {
  const cfg: Config = opts.cfg;
  const env = opts.env ?? {};
  const dist = path.resolve(opts.studioDist ?? DEFAULT_STUDIO_DIST);
  const hooks = opts.hooks ?? {};
  const pollMs = opts.pollMs ?? 500;
  const heartbeatMs = opts.heartbeatMs ?? 15_000;
  const liveRuns = new Map<string, Run>();
  const app = new Hono();

  // ── security: loopback Host + same-origin Origin only (CSRF / DNS-rebinding guard, SPEC §16, §18) ──
  app.use("*", async (c, next) => {
    const port = ctl.port();
    const host = c.req.header("host");
    if (host && port > 0 && ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host.toLowerCase())) {
      return json(errorBody("bad_host", "this server only answers on 127.0.0.1 and localhost"), 403);
    }
    const origin = c.req.header("origin");
    if (origin !== undefined && !(port > 0 ? [`http://127.0.0.1:${port}`, `http://localhost:${port}`] : []).includes(origin.toLowerCase())) {
      return json(errorBody("bad_origin", "cross-origin requests are not allowed"), 403);
    }
    await next();
    try {
      c.res.headers.set("x-content-type-options", "nosniff");
      c.res.headers.set("referrer-policy", "no-referrer");
      if (!c.req.path.startsWith("/api/")) {
        c.res.headers.set(
          "content-security-policy",
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
        );
      }
    } catch {
      // immutable response headers: skip
    }
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return json(errorBody(err.code, err.message), err.status);
    if (err instanceof Error && err.name === "ConfigError") return json(errorBody("bad_request", err.message), 400);
    void c;
    return json(errorBody("internal_error", redactError(err)), 500);
  });
  app.notFound(() => json(errorBody("not_found", "no such route"), 404));

  // ── helpers bound to cfg ──
  const runDir = (id: string): string => {
    if (!RUN_ID.test(id) || id.includes("..")) throw new HttpError(400, "bad_run_id", "invalid run id");
    return path.join(path.resolve(cfg.runsDir), id);
  };
  const readState = async (id: string): Promise<{ dir: string; state: RunState }> => {
    const dir = runDir(id);
    const raw = await readJsonFile(path.join(dir, "run.json"));
    if (raw === undefined) throw new HttpError(404, "run_not_found", "run not found: " + id);
    const parsed = RunState.safeParse(raw);
    if (!parsed.success) throw new HttpError(422, "invalid_run", "run.json is not a valid RunState");
    return { dir, state: parsed.data };
  };
  const getRun = async (id: string): Promise<Run> => {
    const live = liveRuns.get(id);
    if (live) return live;
    await readState(id); // 404 first
    return openRun(cfg, id);
  };
  const readBody = async (c: Context): Promise<Record<string, unknown>> => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new HttpError(400, "bad_json", "request body must be JSON");
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new HttpError(400, "bad_json", "request body must be a JSON object");
    return raw as Record<string, unknown>;
  };
  const notWired = (what: string): HttpError =>
    new HttpError(501, "not_implemented", what + " is not connected to the pipeline in this build of the server yet");

  // ── GET /api/health, /toolchains, /workers ──
  app.get("/api/health", () => json({ ok: true, version: pkg.version }));

  let tc: { at: number; p: Promise<DetectedToolchain[]> } | undefined;
  app.get("/api/toolchains", async () => {
    if (!tc || Date.now() - tc.at > 30_000) tc = { at: Date.now(), p: detectToolchains() };
    return json(await tc.p);
  });

  app.get("/api/workers", () => {
    const active = cfg.worker;
    const sec = cfg.secrets;
    const claudeModel = env.CLAUDE_MODEL?.trim() || (active.kind === "claude" ? active.model : "claude-opus-5-5");
    const claudeModels = [...new Set([claudeModel, ...Object.keys(cfg.prices.workers).filter((m) => m.startsWith("claude-"))])];
    const openaiModel = env.OPENAI_MODEL?.trim() || (active.kind === "openai" ? active.model : undefined);
    const geminiModel = env.GEMINI_MODEL?.trim() || (active.kind === "gemini" ? active.model : undefined);
    const workers = [
      { kind: "claude", label: "Claude", available: Boolean(sec.anthropicApiKey) || active.kind === "claude", model: claudeModel, models: claudeModels },
      { kind: "openai", label: "OpenAI", available: Boolean(sec.openaiApiKey && openaiModel), model: openaiModel ?? null, models: openaiModel ? [openaiModel] : [] },
      { kind: "gemini", label: "Gemini", available: Boolean(sec.geminiApiKey && geminiModel), model: geminiModel ?? null, models: geminiModel ? [geminiModel] : [] },
      { kind: "savant", label: "Savant (warm archive, one call per module)", available: Boolean(sec.subqApiKey), model: cfg.subq.model, models: [cfg.subq.model] },
      { kind: "savant-low", label: "Savant (low effort)", available: Boolean(sec.subqApiKey), model: cfg.subq.model, models: [cfg.subq.model] },
    ];
    return json({ default: active, defaultLabel: workerLabel(active), concurrency: cfg.workerConcurrency, workers });
  });

  // ── runs ──
  app.get("/api/runs", async () => json(await listRuns(cfg)));

  app.post("/api/runs", async (c) => {
    const b = await readBody(c);
    const input = typeof b.input === "string" ? b.input.trim() : "";
    const to = typeof b.to === "string" ? b.to.trim() : "";
    if (!input) throw new HttpError(400, "bad_request", "input is required (a local folder or https://github.com/<owner>/<repo>)");
    if (!to) throw new HttpError(400, "bad_request", "to (target language) is required");
    const req: StartRunRequest = { input, to };
    if (typeof b.framework === "string" && b.framework.trim()) req.framework = b.framework.trim();
    if (b.review !== undefined) req.review = b.review === true;
    if (b.worker !== undefined) {
      const w = WorkerSpec.safeParse(b.worker);
      if (!w.success) throw new HttpError(400, "bad_request", "worker is not a valid worker spec");
      req.worker = w.data;
    }
    if (!hooks.startRun) throw notWired("starting a run");
    const run = await hooks.startRun(req);
    liveRuns.set(run.id, run);
    return json({ runId: run.id }, 201);
  });

  app.get("/api/runs/:id", async (c) => json((await readState(c.req.param("id"))).state));

  // ── SSE: past events, then live ones ──
  app.get("/api/runs/:id/events", async (c) => {
    const id = c.req.param("id");
    const { dir } = await readState(id);
    const lastId = nonNegInt(c.req.header("last-event-id"));
    const from = lastId !== undefined ? lastId + 1 : Math.max(1, nonNegInt(c.req.query("from")) ?? 1);
    const live = liveRuns.get(id);
    const file = path.join(dir, "events.jsonl");
    return sseResponse(
      c.req.raw.signal,
      (signal) => toMessages(live ? followBus(live.events, from, signal) : tailEvents(file, from, signal, pollMs)),
      heartbeatMs,
    );
  });

  app.get("/api/runs/:id/replay", async (c) => {
    const { dir } = await readState(c.req.param("id"));
    const rawSpeed = Number(c.req.query("speed") ?? "1");
    const speed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? Math.min(Math.max(rawSpeed, 0.25), 200) : 1;
    const lastId = nonNegInt(c.req.header("last-event-id"));
    const from = lastId !== undefined ? lastId + 1 : Math.max(1, nonNegInt(c.req.query("from")) ?? 1);
    return sseResponse(c.req.raw.signal, (signal) => replayEvents(path.join(dir, "events.jsonl"), from, speed, signal), heartbeatMs);
  });

  // ── IR, equivalence report, files ──
  app.get("/api/runs/:id/ir", async (c) => {
    const { dir } = await readState(c.req.param("id"));
    const rawIr = await readJsonFile(path.join(dir, "ir", "feature_ir.json"));
    if (rawIr === undefined) throw new HttpError(404, "ir_not_found", "this run has not lifted its IR yet");
    const ir = FeatureIR.safeParse(rawIr);
    if (!ir.success) throw new HttpError(422, "invalid_ir", "feature_ir.json does not match the FeatureIR schema");
    const rawVectors = await readJsonFile(path.join(dir, "ir", "vectors.json"));
    const vectors = (Array.isArray(rawVectors) ? rawVectors : []).flatMap((v) => {
      const p = Vector.safeParse(v);
      return p.success ? [p.data] : [];
    });
    return json({ ir: ir.data, vectors });
  });

  // Additive (not in SPEC §16): the Equivalence tab needs the mismatch details.
  app.get("/api/runs/:id/report", async (c) => {
    const { dir } = await readState(c.req.param("id"));
    const raw = await readJsonFile(path.join(dir, "reports", "equivalence_report.json"));
    if (raw === undefined) throw new HttpError(404, "report_not_found", "this run has no equivalence report yet");
    const rep = EquivalenceReport.safeParse(raw);
    if (!rep.success) throw new HttpError(422, "invalid_report", "equivalence_report.json does not match the schema");
    return json(rep.data);
  });

  app.get("/api/runs/:id/tree", async (c) => {
    const { dir, state } = await readState(c.req.param("id"));
    const side = parseSide(c.req.query("side") ?? "target");
    const root = await sideRoot(dir, state, side);
    if (!root) return json({ side, files: [], truncated: false });
    return json(await listTree(root, side));
  });

  app.get("/api/runs/:id/file", async (c) => {
    const { dir, state } = await readState(c.req.param("id"));
    const side = parseSide(c.req.query("side"));
    const root = await sideRoot(dir, state, side);
    if (!root) throw new HttpError(404, "side_not_found", "this run has no " + side + " folder yet");
    const text = await readSideFile(root, c.req.query("path"));
    return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  });

  // ── actions that need the pipeline (hooks) ──
  app.post("/api/runs/:id/oracle", async (c) => {
    const b = await readBody(c);
    const question = typeof b.question === "string" ? b.question.trim() : "";
    if (!question) throw new HttpError(400, "bad_request", "question is required");
    if (question.length > 8000) throw new HttpError(400, "bad_request", "question is too long (max 8000 characters)");
    if (!hooks.askOracle) throw notWired("the oracle chat");
    const run = await getRun(c.req.param("id"));
    return json(await hooks.askOracle(run, { question }));
  });

  app.post("/api/runs/:id/resume", async (c) => {
    if (!hooks.resumeRun) throw notWired("resume");
    await hooks.resumeRun(await getRun(c.req.param("id")));
    return json({ ok: true });
  });

  app.post("/api/runs/:id/verify", async (c) => {
    if (!hooks.verifyRun) throw notWired("verify");
    await hooks.verifyRun(await getRun(c.req.param("id")));
    return json({ ok: true });
  });

  app.all("/api/*", () => json(errorBody("not_found", "no such API route"), 404));

  // ── the Studio itself ──
  app.get("*", async (c) => serveStudio(dist, c.req.path));

  return { app, registerRun: (run) => void liveRuns.set(run.id, run) };
}

