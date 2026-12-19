import path from "node:path";

export class UnsafePathError extends Error {
  override name = "UnsafePathError";
}

/** True when p is root itself or inside root (after resolving). */
export function isInside(root: string, p: string): boolean {
  const r = path.resolve(root);
  const q = path.resolve(p);
  return q === r || q.startsWith(r + path.sep);
}

/** Join a model- or user-supplied relative path onto root, refusing anything that could escape it. */
export function safeJoin(root: string, rel: string): string {
  if (!rel || rel.includes("\0")) throw new UnsafePathError("empty or invalid path");
  if (path.isAbsolute(rel) || rel.startsWith("/") || rel.startsWith("~")) throw new UnsafePathError("absolute path not allowed: " + rel);
  if (rel.includes("\\")) throw new UnsafePathError("backslash not allowed: " + rel);
  if (rel.split("/").some((part) => part === "..")) throw new UnsafePathError("'..' not allowed: " + rel);
  const full = path.resolve(root, rel);
  if (!isInside(root, full) || full === path.resolve(root)) throw new UnsafePathError("path escapes root: " + rel);
  return full;
}
