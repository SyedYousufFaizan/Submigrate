import { expect, test } from "bun:test";
import { DetectedToolchain } from "@submigrate/schemas";
import { detectToolchains, findBinary } from "../src/toolchain/detect";

test("detects bun and git with versions and absolute paths", async () => {
  const found = await detectToolchains();
  for (const t of found) expect(DetectedToolchain.safeParse(t).success).toBe(true);
  const bun = found.find((t) => t.name === "bun");
  const git = found.find((t) => t.name === "git");
  expect(bun).toBeDefined();
  expect(git).toBeDefined();
  expect(bun!.version).toMatch(/\d+\.\d+/);
  expect(git!.version).toContain("git version");
  expect(bun!.path.startsWith("/")).toBe(true);
}, 15_000);

test("findBinary returns undefined for unknown programs and empty PATH", async () => {
  expect(await findBinary("definitely-not-a-real-binary-xyz")).toBeUndefined();
  expect(await findBinary("bun", "")).toBeUndefined();
});
