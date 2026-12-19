// Serves the built Studio (apps/studio/dist) — no framework, no external assets.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isInside } from "@submigrate/core/util/paths";

export const DEFAULT_STUDIO_DIST = fileURLToPath(new URL("../../studio/dist", import.meta.url));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const NOT_BUILT = "<!doctype html><meta charset=utf-8><title>SubMigrate</title><body style=\"font:16px system-ui;background:#0b0d12;color:#e6e8ee;padding:48px\"><h1>Studio is not built yet</h1><p>Run <code>bun run studio:build</code>, then reload this page.</p>";

async function readIfFile(file: string): Promise<Buffer | undefined> {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return undefined;
    return await fs.promises.readFile(file);
  } catch {
    return undefined;
  }
}

function respond(file: string, body: Buffer): Response {
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  return new Response(new Uint8Array(body), { headers: { "content-type": type, "cache-control": "no-store" } });
}

/** GET a file from dist. "/" and unknown extension-less paths fall back to index.html. */
export async function serveStudio(dist: string, urlPath: string): Promise<Response> {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (rel.includes("\0") || rel.includes("\\") || rel.split("/").includes("..")) return new Response("not found", { status: 404 });
  rel = rel.replace(/^\/+/, "");
  const wantsPage = rel === "" || path.extname(rel) === "";
  if (rel === "") rel = "index.html";
  const full = path.resolve(dist, rel);
  if (!isInside(dist, full)) return new Response("not found", { status: 404 });
  const hit = await readIfFile(full);
  if (hit) return respond(full, hit);
  if (wantsPage) {
    const index = path.join(dist, "index.html");
    const page = await readIfFile(index);
    if (page) return respond(index, page);
    return new Response(NOT_BUILT, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } });
  }
  return new Response("not found", { status: 404 });
}
