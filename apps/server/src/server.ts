import { createApp } from "./app";
import type { RunningServer, ServerOptions } from "./types";

export const DEFAULT_PORT = 8765;

/** Start the API + Studio on 127.0.0.1 only. port 0 picks a free port. Throws "port N is already in use" on EADDRINUSE. */
export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const wanted = opts.port ?? DEFAULT_PORT;
  let actual = wanted;
  const { app, registerRun } = createApp(opts, { port: () => actual });
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: wanted,
      idleTimeout: 255, // SSE streams are quiet between events; heartbeats keep them alive anyway
      fetch: (req) => app.fetch(req),
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") throw new Error("port " + wanted + " is already in use (pass --port <n>)");
    throw e;
  }
  actual = server.port ?? wanted;
  return {
    hostname: "127.0.0.1",
    port: actual,
    url: "http://127.0.0.1:" + actual,
    registerRun,
    async stop() {
      await server.stop(true);
    },
  };
}
