import type { Command } from "commander";
import { loadConfig, type Config } from "@submigrate/core/config";

export interface GlobalOpts {
  runsDir?: string;
  json?: boolean;
  yes?: boolean;
  quiet?: boolean;
  verbose?: boolean;
}

export function globals(cmd: Command): GlobalOpts {
  return cmd.optsWithGlobals() as GlobalOpts;
}

/** The only place the CLI turns process.env into a Config. */
export function getConfig(cmd: Command): Config {
  const cfg = loadConfig(process.env);
  const g = globals(cmd);
  if (g.runsDir) cfg.runsDir = g.runsDir;
  return cfg;
}

export function fail(message: string, code = 1): never {
  console.error("error: " + message);
  process.exit(code);
}
