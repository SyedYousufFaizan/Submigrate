import { expect, test } from "bun:test";
import { loadConfig } from "../src/config";

test("SUBQ_SAVANT_API_KEY works as an alias for SUBQ_API_KEY", () => {
  expect(loadConfig({ SUBQ_SAVANT_API_KEY: "a" }).secrets.subqApiKey).toBe("a");
  expect(loadConfig({ SUBQ_API_KEY: "b", SUBQ_SAVANT_API_KEY: "a" }).secrets.subqApiKey).toBe("b");
});
