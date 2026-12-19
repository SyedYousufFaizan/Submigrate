import type { Command } from "commander";
import { openRun } from "@submigrate/core/run";
// Relative on purpose: apps/cli does not list @submigrate/server as a dependency (no bun add in this track).
import { startServer, DEFAULT_PORT } from "../../../server/src/index";
import { fail, getConfig } from "../context";

function parsePort(raw: string | undefined): number {
  const v = raw === undefined || raw.trim() === "" ? DEFAULT_PORT : Number(raw);
  if (!Number.isInteger(v) || v < 1 || v > 65535) fail("--port must be a whole number between 1 and 65535 (got " + raw + ")", 3);
  return v;
}

export function register(program: Command): void {
  program
    .command("studio")
    .description("Start the Studio web UI (http://127.0.0.1:8765) for a run")
    .option("--run <id>", "open this run (default: the newest run)")
    .option("--port <n>", "port to listen on (default: SUBMIGRATE_PORT or " + DEFAULT_PORT + ")")
    .action(async (opts: { run?: string; port?: string }, cmd: Command) => {
      const cfg = getConfig(cmd);
      // The only place the Studio reads the port from the environment (apps may read process.env).
      const port = parsePort(opts.port ?? process.env.SUBMIGRATE_PORT);
      if (opts.run) {
        try {
          await openRun(cfg, opts.run);
        } catch (e) {
          fail(e instanceof Error ? e.message : String(e), 3);
        }
      }

      let server: Awaited<ReturnType<typeof startServer>>;
      try {
        // Only non-secret names are passed along, so /api/workers can list model names.
        const { CLAUDE_MODEL, OPENAI_MODEL, GEMINI_MODEL } = process.env;
        // TODO(integrator): pass `hooks` ({ startRun, askOracle, resumeRun, verifyRun }) once core exports
        // runPipeline/askOracle. Until then those POST routes answer 501 "not_implemented".
        server = await startServer({ cfg, port, env: { CLAUDE_MODEL, OPENAI_MODEL, GEMINI_MODEL } });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e), 1);
      }

      const url = server.url + (opts.run ? "/?run=" + encodeURIComponent(opts.run) : "/");
      console.log("SubMigrate Studio → " + url);
      console.log("Runs folder: " + cfg.runsDir + " · press Ctrl+C to stop");
      const stop = (): void => {
        void server.stop().finally(() => process.exit(0));
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
}
