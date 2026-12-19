import type { Command } from "commander";
import { detectToolchains } from "@submigrate/core/toolchain/detect";
import { globals } from "../context";

export function register(program: Command): void {
  program
    .command("toolchains")
    .description("List detected compilers and runtimes with versions")
    .action(async (_opts: unknown, cmd: Command) => {
      const found = await detectToolchains();
      if (globals(cmd).json) {
        process.stdout.write(JSON.stringify(found, null, 2) + "\n");
        return;
      }
      if (found.length === 0) {
        console.log("No toolchains found on PATH.");
        return;
      }
      const rows = [["NAME", "VERSION", "PATH"], ...found.map((t) => [t.name, t.version, t.path])];
      const w0 = Math.max(...rows.map((r) => r[0]!.length));
      const w1 = Math.max(...rows.map((r) => r[1]!.length));
      for (const r of rows) console.log(r[0]!.padEnd(w0) + "  " + r[1]!.padEnd(w1) + "  " + r[2]!);
    });
}
