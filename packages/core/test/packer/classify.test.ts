import { expect, test } from "bun:test";
import { detectSourceLanguage, isTestPath } from "../../src/packer/classify";

test("isTestPath matches SPEC §12.3 patterns", () => {
  const tests = [
    "tests/test_lexer.py", "test/foo.go", "spec/a.rb", "specs/b.ts", "src/__tests__/x.js", "pkg/testdata/in.json", "a/test_data/x.txt",
    "fixtures/f.json", "test_parser.py", "jmespath/test_x.py", "lexer_test.go", "lexer_test.py", "lexer_test.rs", "a.test.ts", "b.spec.jsx",
    "c.test.js", "d.spec.tsx", "src/FooTest.java", "src/FooTests.cs", "BarTest.kt", "foo_spec.rb",
  ];
  for (const p of tests) expect([p, isTestPath(p)]).toEqual([p, true]);
  const sources = [
    "jmespath/parser.py", "README.md", "setup.py", "testing.py", "contest/x.py", "src/latest.go", "attest_x.py", "a.tests.ts", "lib/Test.txt",
    "mytests/x.py", "test.py", "pytest.ini", "CHANGELOG.rst",
  ];
  for (const p of sources) expect([p, isTestPath(p)]).toEqual([p, false]);
});

test("detectSourceLanguage counts extensions", () => {
  expect(detectSourceLanguage(["a.py", "b.py", "c.go", "README.md"])).toBe("python");
  expect(detectSourceLanguage(["a.rs", "b.rs", "Cargo.toml"])).toBe("rust");
  expect(detectSourceLanguage(["x.ts", "y.tsx", "z.js"])).toBe("typescript");
  expect(detectSourceLanguage(["README.md", "LICENSE"])).toBe("unknown");
  expect(detectSourceLanguage(["a.go", "b.py"])).toBe("go"); // tie → alphabetical
});
