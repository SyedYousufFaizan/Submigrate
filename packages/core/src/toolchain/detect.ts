// Detect installed compilers/runtimes (SPEC §11.5).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DetectedToolchain } from "@submigrate/schemas";
import { runCmd } from "../util/proc";

/** Language binaries we look for, in display order. All are in ALLOWED_BINARIES. */
export const LANGUAGE_BINARIES: readonly string[] = [
  "go", "cargo", "rustc", "node", "bun", "deno", "python3", "uv", "java", "dotnet", "ruby", "elixir", "zig", "swift",
  "kotlinc", "clang", "gcc", "git",
];

/** First PATH entry holding an executable named bin, or undefined. */
export async function findBinary(bin: string, pathEnv: string | undefined = process.env.PATH): Promise<string | undefined> {
  const dirs = (pathEnv ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, bin);
    try {
      await fs.promises.access(full, fs.constants.X_OK);
      const st = await fs.promises.stat(full);
      if (st.isFile()) return full;
    } catch {
      // not here
    }
  }
  return undefined;
}

function versionArgs(bin: string): string[] {
  return bin === "go" ? ["go", "version"] : [bin, "--version"];
}

async function detectOne(bin: string): Promise<DetectedToolchain | undefined> {
  const found = await findBinary(bin);
  if (!found) return undefined;
  try {
    const r = await runCmd(versionArgs(bin), { cwd: os.tmpdir(), timeoutMs: 3000, maxOutputBytes: 64 * 1024 });
    if (r.timedOut || r.exitCode !== 0) return undefined;
    const line = (r.stdout + "\n" + r.stderr).split("\n").map((l) => l.trim()).find((l) => l.length > 0);
    if (!line) return undefined;
    return { name: bin, version: line, path: found };
  } catch {
    return undefined;
  }
}

/** Every language toolchain that is installed and answers its version command, in parallel. */
export async function detectToolchains(): Promise<DetectedToolchain[]> {
  const results = await Promise.all(LANGUAGE_BINARIES.map((b) => detectOne(b)));
  return results.filter((r): r is DetectedToolchain => r !== undefined);
}
