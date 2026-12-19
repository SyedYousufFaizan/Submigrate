import type { Command } from "commander";

/** Commands from SPEC §15 that later milestones implement. Remove a name here when its real command file is registered. */
const PENDING = ["run", "lift", "red", "lower", "verify", "resume", "status", "ask", "chat", "export"];

export function register(program: Command): void {
  for (const name of PENDING) {
    program
      .command(name)
      .description("(not implemented yet)")
      .argument("[args...]")
      .allowUnknownOption()
      .action(() => {
        console.error("error: '" + name + "' is not implemented yet");
        process.exit(1);
      });
  }
}
