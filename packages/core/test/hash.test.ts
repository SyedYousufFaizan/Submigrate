import { expect, test } from "bun:test";
import { sha256Hex } from "../src/util/hash";

test("sha256Hex matches known vectors", () => {
  expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(sha256Hex(new Uint8Array([97, 98, 99]))).toBe(sha256Hex("abc"));
});
