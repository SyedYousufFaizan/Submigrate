import { expect, test } from "bun:test";
import { getPreset, mergeToolchain, PRESETS } from "../../src/toolchain/presets";

test("getPreset is case-insensitive and accepts aliases", () => {
  expect(getPreset("Go")?.id).toBe("go");
  expect(getPreset("golang")?.id).toBe("go");
  expect(getPreset("RUST")?.id).toBe("rust");
  expect(getPreset("ts")?.id).toBe("typescript");
  expect(getPreset("py")?.id).toBe("python");
  expect(getPreset("elixir")).toBeUndefined();
});

test("Go preset matches the SPEC table", () => {
  const go = PRESETS.go.toolchain("jmespath");
  expect(go.manifestFiles["go.mod"]).toBe("module jmespath\n\ngo 1.22\n");
  expect(go.buildCmd).toBe("go test -count=1 -run ^$ ./...");
  expect(go.testCmd).toBe("go test -count=1 -json ./...");
  expect(go.testParser).toBe("go-json");
  expect(go.stubBody).toBe('panic("submigrate: not implemented")');
  expect(go.oracleFile).toBe("cmd/submigrate_oracle/main.go");
  expect(go.oracleCmd).toBe("go run ./cmd/submigrate_oracle");
  expect(go.preset).toBe("go");
  expect(PRESETS.go.guardFile?.path).toBe("submigrate_guard_test.go");
  expect(PRESETS.go.guardFile?.content("jmespath")).toBe(
    '// submigrate_guard_test.go\npackage jmespath\n\nimport "testing"\n\nfunc submigrateGuard(t *testing.T) {\n\tif r := recover(); r != nil {\n\t\tt.Errorf("panic: %v", r)\n\t}\n}\n',
  );
});

test("Rust preset: crate name, serde deps, commands", () => {
  const rs = PRESETS.rust.toolchain("jmespath-rs");
  const toml = rs.manifestFiles["Cargo.toml"]!;
  expect(toml).toContain('name = "jmespath_rs"');
  expect(toml).toContain('edition = "2021"');
  expect(toml).toContain('serde = { version = "1", features = ["derive"] }');
  expect(toml).toContain('serde_json = "1"');
  expect(rs.buildCmd).toBe("cargo test --no-run --quiet");
  expect(rs.testCmd).toBe("cargo test --no-fail-fast");
  expect(rs.testParser).toBe("cargo");
  expect(rs.oracleFile).toBe("src/bin/submigrate_oracle.rs");
  expect(rs.oracleCmd).toBe("cargo run --quiet --release --bin submigrate_oracle");
});

test("TypeScript and Python presets exist with the SPEC commands", () => {
  const ts = PRESETS.typescript.toolchain("pkg");
  expect(ts.setupCmds).toEqual(["bun install"]);
  expect(ts.buildCmd).toBe("bunx tsc --noEmit");
  expect(ts.testCmd).toBe("bunx vitest run --reporter=json");
  expect(ts.testParser).toBe("vitest-json");
  const py = PRESETS.python.toolchain("pkg");
  expect(py.testCmd).toBe("uv run --with pytest python -m pytest -q -rA");
  expect(py.testParser).toBe("pytest");
});

test("mergeToolchain: preset commands win and every override is listed", () => {
  const { spec, overrides } = mergeToolchain(
    "golang",
    { language: "go", buildCmd: "go build ./...", testCmd: "go test ./...", manifestFiles: { "go.mod": "module x\n", "go.sum": "junk" } },
    "jmespath",
  );
  expect(spec.buildCmd).toBe("go test -count=1 -run ^$ ./...");
  expect(spec.testCmd).toBe("go test -count=1 -json ./...");
  expect(spec.preset).toBe("go");
  expect(spec.manifestFiles).toEqual({ "go.mod": "module jmespath\n\ngo 1.22\n" });
  expect(overrides.some((o) => o.startsWith("buildCmd:"))).toBe(true);
  expect(overrides.some((o) => o.startsWith("testCmd:"))).toBe(true);
  expect(overrides.some((o) => o.includes("go.sum"))).toBe(true);
  expect(overrides.some((o) => o.includes("go.mod"))).toBe(true);
});

test("mergeToolchain: Cargo dependency allowlist", () => {
  const proposed = '[package]\nname = "x"\n\n[dependencies]\nserde = "1.0"\nregex = "1"\nreqwest = "0.12"\nindexmap = { version = "2" }\n';
  const { spec, overrides } = mergeToolchain("rust", { manifestFiles: { "Cargo.toml": proposed } }, "jmespath");
  const toml = spec.manifestFiles["Cargo.toml"]!;
  expect(toml).toContain('regex = "1"');
  expect(toml).toContain('indexmap = { version = "2" }');
  expect(toml).not.toContain("reqwest");
  expect(toml).toContain('serde = { version = "1", features = ["derive"] }');
  expect(toml).toContain('name = "jmespath"');
  // deps stay inside [dependencies], before [workspace]
  expect(toml.indexOf('regex = "1"')).toBeLessThan(toml.indexOf("[workspace]"));
  expect(overrides.some((o) => o.includes("reqwest"))).toBe(true);
});

test("mergeToolchain: no preset → proposed as-is, exit-code unless a known parser", () => {
  const proposed = { language: "elixir", buildCmd: "mix compile", testCmd: "mix test", stubBody: "raise \"x\"", oracleFile: "o.exs", oracleCmd: "mix run o.exs" };
  const a = mergeToolchain("elixir", proposed, "pkg");
  expect(a.spec.buildCmd).toBe("mix compile");
  expect(a.spec.testParser).toBe("exit-code");
  expect(a.spec.preset).toBeUndefined();
  expect(a.spec.manifestFiles).toEqual({});
  expect(a.spec.setupCmds).toEqual([]);
  const b = mergeToolchain("elixir", { ...proposed, testParser: "pytest" }, "pkg");
  expect(b.spec.testParser).toBe("pytest");
  const c = mergeToolchain("elixir", { ...proposed, testParser: "exunit" as never }, "pkg");
  expect(c.spec.testParser).toBe("exit-code");
  expect(() => mergeToolchain("elixir", { ...proposed, testCmd: "" }, "pkg")).toThrow(/testCmd/);
  expect(() => mergeToolchain("elixir", undefined, "pkg")).toThrow(/missing/);
});
