import type { Command } from "commander";
import pc from "picocolors";
import { ping, probe, type PingResult, type ProbeFinding } from "@submigrate/core/providers/ping";
import { getConfig, globals } from "../context";

function fmtMs(ms: number | null): string {
  return ms === null ? "n/a" : (ms / 1000).toFixed(2) + " s";
}

function printPing(r: PingResult): void {
  const s = r.savant;
  console.log(pc.bold("Savant"));
  if (s.ok) {
    console.log("  " + pc.green("ok") + "  model " + s.model);
    console.log("  reply       " + JSON.stringify(s.reply));
    if (s.usage) {
      const u = s.usage;
      console.log(
        "  usage       prompt " + u.promptTokens + " · cached " + u.cachedTokens + " · completion " + u.completionTokens + " · reasoning " + u.reasoningTokens,
      );
    } else {
      console.log("  usage       " + pc.yellow("none returned"));
    }
    console.log("  usage keys  " + (s.usageKeys.length ? s.usageKeys.join(", ") : "(none)"));
    console.log("  TTFT " + fmtMs(s.ttftMs) + " · duration " + fmtMs(s.durationMs) + " · cost $" + s.costUsd.toFixed(6));
  } else {
    console.log("  " + pc.red("failed") + "  " + s.error);
  }
  const w = r.worker;
  console.log(pc.bold("Worker"));
  if (w.ok) {
    console.log("  " + pc.green("ok") + "  " + w.label);
    console.log("  reply       " + JSON.stringify(w.reply));
    console.log("  usage       input " + w.usage.input + " · output " + w.usage.output);
  } else {
    console.log("  " + pc.red("failed") + "  " + w.label + ": " + w.error);
  }
}

function printProbe(findings: ProbeFinding[]): void {
  console.log(pc.bold("Probe"));
  for (const f of findings) {
    console.log("  " + (f.ok ? pc.green("✓") : pc.red("✗")) + " " + f.name + ": " + f.detail);
  }
}

export function register(program: Command): void {
  program
    .command("ping")
    .description("check the SubQ key and the worker with one tiny call each")
    .option("--probe", "also probe SubQ API behaviour (non-streaming usage, max_tokens, tool calling)")
    .action(async (opts: { probe?: boolean }, cmd: Command) => {
      const cfg = getConfig(cmd);
      const g = globals(cmd);
      if (!cfg.secrets.subqApiKey) {
        console.error("SUBQ_API_KEY is not set — add it to .env");
        process.exit(3);
      }
      const result = await ping(cfg);
      const findings = opts.probe ? await probe(cfg) : undefined;
      if (g.json) {
        console.log(JSON.stringify(findings ? { ...result, probe: findings } : result, null, 2));
      } else {
        printPing(result);
        if (findings) printProbe(findings);
      }
      process.exit(result.savant.ok && result.worker.ok ? 0 : 1);
    });
}
