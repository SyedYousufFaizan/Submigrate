import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, type Config } from "@submigrate/core/config";
import { createRun } from "@submigrate/core/run";
import { RunState } from "@submigrate/schemas";
import { createApp, startServer } from "../src/index";

const FIXTURES = path.resolve(import.meta.dir, "../../../fixtures");
const base = "/private/tmp/claude-501/s/117007315666/scratchpad/B" + "/server-test-" + Date.now();
const runsDir = path.join(base, "runs");
const dist = path.join(base, "dist");
const PORT = 4321;
const ORIGIN = "http://127.0.0.1:" + PORT;

function makeCfg(env: Record<string, string> = {}): Config {
  const cfg = loadConfig({ SUBMIGRATE_WORKER: "savant-low", ...env });
  cfg.runsDir = runsDir;
  return cfg;
}

function makeApp(over: Partial<Parameters<typeof createApp>[0]> = {}) {
  return createApp({ cfg: makeCfg(), studioDist: dist, pollMs: 25, heartbeatMs: 60_000, ...over }, { port: () => PORT });
}

interface Msg {
  id?: string;
  event?: string;
  data?: string;
}

/** Read the first n real SSE messages (comments and retry lines are skipped), then hang up. */
async function readSse(res: Response, n: number, timeoutMs = 4000): Promise<Msg[]> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const out: Msg[] = [];
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (out.length < n) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const chunk = await Promise.race([reader.read(), new Promise<{ done: true; value?: undefined }>((r) => setTimeout(() => r({ done: true }), left))]);
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const m: Msg = {};
        for (const line of block.split("\n")) {
          if (line.startsWith("id: ")) m.id = line.slice(4);
          else if (line.startsWith("event: ")) m.event = line.slice(7);
          else if (line.startsWith("data: ")) m.data = (m.data ?? "") + line.slice(6);
        }
        if (m.event !== undefined) out.push(m);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return out;
}

beforeAll(async () => {
  await fs.promises.mkdir(runsDir, { recursive: true });
  await fs.promises.cp(path.join(FIXTURES, "demo-run"), path.join(runsDir, "demo-run"), { recursive: true });
  await fs.promises.mkdir(dist, { recursive: true });
  await fs.promises.writeFile(path.join(dist, "index.html"), "<!doctype html><title>studio</title>");
  await fs.promises.writeFile(path.join(dist, "main.js"), "console.log(1)");
});

afterAll(async () => {
  await fs.promises.rm(base, { recursive: true, force: true });
});

describe("health, runs, workers", () => {
  test("GET /api/health", async () => {
    const res = await makeApp().app.request("/api/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; version: string };
    expect(body.ok).toBe(true);
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("GET /api/runs lists a temp copy of the fixture, flagged as fixture", async () => {
    const res = await makeApp().app.request("/api/runs");
    expect(res.status).toBe(200);
    const runs = (await res.json()) as { runId: string; fixture?: boolean }[];
    expect(runs.map((r) => r.runId)).toEqual(["demo-run"]);
    expect(runs[0]!.fixture).toBe(true);
  });

  test("GET /api/runs/:id returns a valid RunState; unknown and malformed ids give JSON errors", async () => {
    const { app } = makeApp();
    const ok = await app.request("/api/runs/demo-run");
    expect(ok.status).toBe(200);
    expect(RunState.safeParse(await ok.json()).success).toBe(true);

    const missing = await app.request("/api/runs/nope");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("run_not_found");

    const bad = await app.request("/api/runs/..%2F..%2Fetc");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("bad_run_id");
  });

  test("GET /api/workers lists kinds and models but never a key", async () => {
    const secret = "sk-test-DO-NOT-LEAK-123456";
    const cfg = makeCfg({ SUBQ_API_KEY: secret, ANTHROPIC_API_KEY: secret + "a", OPENAI_API_KEY: secret + "o" });
    const { app } = createApp({ cfg, studioDist: dist }, { port: () => PORT });
    const res = await app.request("/api/workers");
    const text = await res.text();
    expect(text).not.toContain("DO-NOT-LEAK");
    const body = JSON.parse(text) as { workers: { kind: string; available: boolean }[] };
    expect(body.workers.map((w) => w.kind)).toEqual(["claude", "openai", "gemini", "savant", "savant-low"]);
    expect(body.workers.find((w) => w.kind === "claude")!.available).toBe(true);
    expect(body.workers.find((w) => w.kind === "gemini")!.available).toBe(false);
  });

  test("GET /api/toolchains returns an array", async () => {
    const res = await makeApp().app.request("/api/toolchains");
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  test("unknown API routes give a JSON 404", async () => {
    const res = await makeApp().app.request("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});

describe("files and IR", () => {
  test("GET /tree lists the target workspace and the source folder", async () => {
    const { app } = makeApp();
    const target = (await (await app.request("/api/runs/demo-run/tree?side=target")).json()) as { files: { path: string }[] };
    expect(target.files.map((f) => f.path)).toContain("lexer.go");
    const source = (await (await app.request("/api/runs/demo-run/tree?side=source")).json()) as { files: { path: string }[] };
    expect(source.files.map((f) => f.path)).toContain("parser.py");
    const bad = await app.request("/api/runs/demo-run/tree?side=sideways");
    expect(bad.status).toBe(400);
  });

  test("GET /file returns text for a real file", async () => {
    const res = await makeApp().app.request("/api/runs/demo-run/file?side=target&path=lexer.go");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toContain("package");
  });

  test("GET /file rejects ../ paths, absolute paths and backslashes", async () => {
    const { app } = makeApp();
    for (const p of ["../run.json", "../../demo-run/run.json", "a/../../run.json", "%2e%2e/run.json", "/etc/passwd", "..\\run.json", ""]) {
      const res = await app.request("/api/runs/demo-run/file?side=target&path=" + (p.startsWith("%") ? p : encodeURIComponent(p)));
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(["unsafe_path", "bad_path"]).toContain(body.error.code);
    }
  });

  test("GET /file refuses a symlink that points outside the folder", async () => {
    const ws = path.join(runsDir, "demo-run", "workspace");
    await fs.promises.symlink(path.join(runsDir, "demo-run", "run.json"), path.join(ws, "escape.json"));
    try {
      const res = await makeApp().app.request("/api/runs/demo-run/file?side=target&path=escape.json");
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unsafe_path");
      const tree = (await (await makeApp().app.request("/api/runs/demo-run/tree?side=target")).json()) as { files: { path: string }[] };
      expect(tree.files.map((f) => f.path)).not.toContain("escape.json");
    } finally {
      await fs.promises.rm(path.join(ws, "escape.json"), { force: true });
    }
  });

  test("GET /file gives 404 for a missing file", async () => {
    const res = await makeApp().app.request("/api/runs/demo-run/file?side=target&path=nope.go");
    expect(res.status).toBe(404);
  });

  test("GET /ir returns the FeatureIR and the vectors; /report returns the equivalence report", async () => {
    const { app } = makeApp();
    const ir = (await (await app.request("/api/runs/demo-run/ir")).json()) as { ir: { modules: unknown[] }; vectors: unknown[] };
    expect(ir.ir.modules.length).toBe(5);
    expect(ir.vectors.length).toBe(36);
    const rep = (await (await app.request("/api/runs/demo-run/report")).json()) as { matched: number; vectors: number };
    expect(rep.matched).toBe(rep.vectors);
  });
});

describe("SSE", () => {
  test("replays events after Last-Event-ID", async () => {
    const res = await makeApp().app.request("/api/runs/demo-run/events", { headers: { "Last-Event-ID": "100" } });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const msgs = await readSse(res, 5);
    expect(msgs.map((m) => m.id)).toEqual(["101", "102", "103", "104", "105"]);
    for (const m of msgs) {
      const e = JSON.parse(m.data!) as { seq: number; type: string };
      expect(String(e.seq)).toBe(m.id!);
      expect(e.type).toBe(m.event!);
    }
  });

  test("?from=<seq> starts at that seq and Last-Event-ID wins over it", async () => {
    const { app } = makeApp();
    const fromOnly = await readSse(await app.request("/api/runs/demo-run/events?from=103"), 3);
    expect(fromOnly.map((m) => m.id)).toEqual(["103", "104", "105"]);
    const both = await readSse(await app.request("/api/runs/demo-run/events?from=1", { headers: { "Last-Event-ID": "104" } }), 1);
    expect(both.map((m) => m.id)).toEqual(["105"]);
  });

  test("tails events.jsonl for runs the server did not start", async () => {
    const dir = path.join(runsDir, "tail-run");
    await fs.promises.cp(path.join(FIXTURES, "demo-run"), dir, { recursive: true });
    const raw = JSON.parse(await fs.promises.readFile(path.join(dir, "run.json"), "utf8")) as { runId: string };
    raw.runId = "tail-run";
    await fs.promises.writeFile(path.join(dir, "run.json"), JSON.stringify(raw));
    const res = await makeApp().app.request("/api/runs/tail-run/events", { headers: { "Last-Event-ID": "105" } });
    setTimeout(() => {
      const line = JSON.stringify({ v: 1, seq: 106, ts: new Date().toISOString(), runId: "tail-run", type: "log", payload: { level: "info", message: "hello from the CLI" } });
      void fs.promises.appendFile(path.join(dir, "events.jsonl"), line + "\n");
    }, 80);
    const msgs = await readSse(res, 1);
    expect(msgs.map((m) => m.id)).toEqual(["106"]);
    expect(JSON.parse(msgs[0]!.data!).payload.message).toBe("hello from the CLI");
  });

  test("replay sends every event in order and then replay_end", async () => {
    const res = await makeApp().app.request("/api/runs/demo-run/replay?speed=200");
    const msgs = await readSse(res, 106, 8000);
    expect(msgs.length).toBe(106);
    expect(msgs[0]!.id).toBe("1");
    expect(msgs[104]!.id).toBe("105");
    expect(msgs[105]!.event).toBe("replay_end");
  });

  test("a run started by this server streams live from its in-memory bus", async () => {
    const repo = path.join(base, "repo");
    await fs.promises.mkdir(repo, { recursive: true });
    const cfg = makeCfg();
    const { app, registerRun } = createApp(
      {
        cfg,
        studioDist: dist,
        pollMs: 60_000, // would never find the event by polling
        heartbeatMs: 60_000,
        hooks: { startRun: (req) => createRun(cfg, { input: req.input, to: req.to }) },
      },
      { port: () => PORT },
    );
    void registerRun;
    const started = await app.request("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ input: repo, to: "go" }),
    });
    expect(started.status).toBe(201);
    const { runId } = (await started.json()) as { runId: string };
    const res = await app.request("/api/runs/" + runId + "/events");
    const first = (await readSse(res, 1))[0]!;
    expect(first.event).toBe("run_started");
  });
});

describe("POST routes without pipeline hooks", () => {
  test("POST /api/runs validates its body, then answers 501 when nothing is wired", async () => {
    const { app } = makeApp();
    const post = (body: unknown) => app.request("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post({ to: "go" })).status).toBe(400);
    expect((await post({ input: "/x" })).status).toBe(400);
    const res = await post({ input: "/x", to: "go" });
    expect(res.status).toBe(501);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_implemented");
    const oracle = await app.request("/api/runs/demo-run/oracle", { method: "POST", body: JSON.stringify({ question: "hi" }) });
    expect(oracle.status).toBe(501);
  });
});

describe("loopback and origin guard", () => {
  test("a foreign Origin or Host is refused; the same origin passes", async () => {
    const { app } = makeApp();
    const evil = await app.request("/api/health", { headers: { origin: "http://evil.example" } });
    expect(evil.status).toBe(403);
    expect(((await evil.json()) as { error: { code: string } }).error.code).toBe("bad_origin");
    const otherPort = await app.request("/api/health", { headers: { origin: "http://127.0.0.1:9999" } });
    expect(otherPort.status).toBe(403);
    expect((await app.request("/api/health", { headers: { origin: ORIGIN } })).status).toBe(200);
    expect((await app.request("/api/health", { headers: { origin: "http://localhost:" + PORT } })).status).toBe(200);
    const rebind = await app.request("/api/health", { headers: { host: "evil.example:" + PORT } });
    expect(rebind.status).toBe(403);
  });

  test("startServer binds 127.0.0.1, serves the Studio and the API, and stops", async () => {
    const server = await startServer({ cfg: makeCfg(), studioDist: dist, port: 0 });
    try {
      expect(server.hostname).toBe("127.0.0.1");
      expect(server.url).toBe("http://127.0.0.1:" + server.port);
      const health = await fetch(server.url + "/api/health");
      expect(((await health.json()) as { ok: boolean }).ok).toBe(true);
      const page = await fetch(server.url + "/");
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<title>studio</title>");
      expect((await fetch(server.url + "/main.js")).headers.get("content-type")).toContain("javascript");
      expect((await fetch(server.url + "/..%2f..%2fetc/passwd")).status).toBe(404);
      const evil = await fetch(server.url + "/api/health", { headers: { origin: "http://evil.example" } });
      expect(evil.status).toBe(403);
      const sse = await fetch(server.url + "/api/runs/demo-run/events", { headers: { "last-event-id": "104" } });
      expect((await readSse(sse, 1)).map((m) => m.id)).toEqual(["105"]);
    } finally {
      await server.stop();
    }
  });

  test("the Studio page says how to build it when dist/ is missing", async () => {
    const { app } = makeApp({ studioDist: path.join(base, "no-such-dist") });
    const res = await app.request("/");
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("studio:build");
  });
});
