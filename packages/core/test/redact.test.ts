import { expect, test } from "bun:test";
import { redact, redactError } from "../src/util/redact";

test("masks provider keys", () => {
  const s = redact("bad key sk-ant-api03-AbCdEf1234567890_xyzXYZ and sk-proj-1234567890abcdefGHIJ end");
  expect(s).not.toContain("sk-ant-api03");
  expect(s).not.toContain("sk-proj-1234567890");
  expect(s).toContain("[redacted]");
  expect(s).toContain("end");
});

test("masks labelled tokens and Bearer headers", () => {
  const tok = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  expect(redact("Authorization: Bearer " + tok)).toBe("Authorization: Bearer [redacted]");
  expect(redact("api_key=" + tok)).toBe("api_key=[redacted]");
  expect(redact('token: "' + tok + '"')).not.toContain(tok);
  expect(redact("x-api-key: " + "0123456789abcdef0123456789abcdef")).not.toContain("0123456789abcdef0123456789abcdef");
});

test("leaves normal text, paths, git SHAs and cache keys alone", () => {
  const normal = "build failed in runs/jmespath-py-go-20261219-101502/workspace/lexer.go:12";
  expect(redact(normal)).toBe(normal);
  const sha = "head 3f786850e387550fdab836ed7e6dc881de23001b";
  expect(redact(sha)).toBe(sha);
  const ck = "cacheKey: submigrate-jmespath-py-go-a1b2c3d4e5f6";
  expect(redact(ck)).toBe(ck);
  expect(redact("TestLexerHandlesUnicodeIdentifiersAndEscapes")).toBe("TestLexerHandlesUnicodeIdentifiersAndEscapes");
});

test("redactError handles Errors, strings and objects", () => {
  expect(redactError(new Error("401 for sk-abcdefghijklmnop1234"))).toBe("401 for [redacted]");
  expect(redactError(new TypeError("x"))).toBe("TypeError: x");
  expect(redactError("plain")).toBe("plain");
  expect(redactError({ a: 1 })).toBe('{"a":1}');
  expect(redactError(undefined)).toBe("undefined");
});
