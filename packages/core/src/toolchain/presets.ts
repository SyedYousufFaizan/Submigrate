// Toolchain presets (SPEC §11.1) and the preset merge rule (SPEC §11.2, D7).
import { TestParserId, ToolchainSpec, type PresetId } from "@submigrate/schemas";

export interface Preset {
  id: PresetId;
  testFramework: string;
  /** Plain-English layout rules, pasted into prompts. */
  layoutRules: string;
  /** The full toolchain spec for this preset, including manifest files. */
  toolchain(packageName: string): ToolchainSpec;
  /** A fixed helper file written before tests run (Go panic guard). */
  guardFile?: { path: string; content(packageName: string): string };
  /** Matches one compile-error location line (SPEC §13.3). */
  errorPattern: RegExp;
}

/** Rust crates Savant may add to Cargo.toml [dependencies]. */
export const RUST_DEPENDENCY_ALLOWLIST: readonly string[] = ["serde", "serde_json", "thiserror", "regex", "once_cell", "indexmap"];

/** A Go package clause needs an identifier: last path segment, non-identifier characters → "_". */
export function goPackageName(packageName: string): string {
  const last = packageName.split("/").filter(Boolean).pop() ?? "main";
  let id = last.replace(/[^A-Za-z0-9_]/g, "_").toLowerCase();
  if (!/^[a-z_]/.test(id)) id = "p" + id;
  return id;
}

/** Cargo package name: "-" → "_", other unsafe characters → "_". */
export function rustCrateName(packageName: string): string {
  let id = packageName.replace(/-/g, "_").replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z_]/.test(id)) id = "c" + id;
  return id;
}

function goGuard(packageName: string): string {
  return `// submigrate_guard_test.go
package ${goPackageName(packageName)}

import "testing"

func submigrateGuard(t *testing.T) {
	if r := recover(); r != nil {
		t.Errorf("panic: %v", r)
	}
}
`;
}

function cargoToml(packageName: string): string {
  return `[package]
name = "${rustCrateName(packageName)}"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"

[workspace]
`;
}

const GO: Preset = {
  id: "go",
  testFramework: "go test (testing package)",
  layoutRules: [
    "One Go package at the workspace root; the module path is in go.mod and every .go file uses the same package clause.",
    "Put each module in its targetPath (e.g. lexer.go) and its tests in its testPath (e.g. lexer_test.go), in the same package.",
    "Every test function name starts with Test + the module's testNamePrefix, and its first line is `defer submigrateGuard(t)`.",
    "submigrateGuard is defined in submigrate_guard_test.go (already written) — never redefine or edit it.",
    "Standard library only: no third-party imports, no go.sum.",
    "The oracle is cmd/submigrate_oracle/main.go (package main); it imports the package by its module path.",
  ].join("\n"),
  toolchain: (packageName) =>
    ToolchainSpec.parse({
      language: "go",
      preset: "go",
      manifestFiles: { "go.mod": "module " + packageName + "\n\ngo 1.22\n" },
      setupCmds: [],
      buildCmd: "go test -count=1 -run ^$ ./...",
      testCmd: "go test -count=1 -json ./...",
      testParser: "go-json",
      stubBody: 'panic("submigrate: not implemented")',
      oracleFile: "cmd/submigrate_oracle/main.go",
      oracleCmd: "go run ./cmd/submigrate_oracle",
    }),
  guardFile: { path: "submigrate_guard_test.go", content: goGuard },
  errorPattern: /^(?:\.\/)?(\S+\.go):(\d+):(\d+)/,
};

const RUST: Preset = {
  id: "rust",
  testFramework: "cargo test (built-in #[test])",
  layoutRules: [
    "One library crate. src/lib.rs declares `pub mod <name>;` for every module (src/<name>.rs).",
    "Tests for a module go in tests/<module>_test.rs (integration tests using the crate by name).",
    "Every test function name starts with the module's testNamePrefix (snake_case).",
    "Dependencies allowed: serde, serde_json, thiserror, regex, once_cell, indexmap — nothing else.",
    "The oracle is src/bin/submigrate_oracle.rs; it uses the library crate by name and serde_json.",
  ].join("\n"),
  toolchain: (packageName) =>
    ToolchainSpec.parse({
      language: "rust",
      preset: "rust",
      manifestFiles: { "Cargo.toml": cargoToml(packageName) },
      setupCmds: [],
      buildCmd: "cargo test --no-run --quiet",
      testCmd: "cargo test --no-fail-fast",
      testParser: "cargo",
      stubBody: 'todo!("submigrate: not implemented")',
      oracleFile: "src/bin/submigrate_oracle.rs",
      oracleCmd: "cargo run --quiet --release --bin submigrate_oracle",
    }),
  errorPattern: /-->\s+(\S+\.rs):(\d+):(\d+)/,
};

const TYPESCRIPT: Preset = {
  id: "typescript",
  testFramework: "vitest",
  layoutRules: [
    "ES modules, strict TypeScript. Module code in src/<name>.ts, tests in test/<name>.test.ts.",
    "Tests import { describe, test, expect } from \"vitest\". Test names start with the module's testNamePrefix.",
    "No runtime dependencies. The oracle is submigrate_oracle.ts at the workspace root, run with bun.",
  ].join("\n"),
  toolchain: (packageName) =>
    ToolchainSpec.parse({
      language: "typescript",
      preset: "typescript",
      manifestFiles: {
        "package.json":
          JSON.stringify(
            { name: packageName, version: "0.1.0", private: true, type: "module", devDependencies: { typescript: "^5.9.0", vitest: "^3.2.0" } },
            null,
            2,
          ) + "\n",
        "tsconfig.json":
          JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "Bundler",
                strict: true,
                noEmit: true,
                skipLibCheck: true,
                esModuleInterop: true,
                isolatedModules: true,
              },
              include: ["src", "test"],
            },
            null,
            2,
          ) + "\n",
      },
      setupCmds: ["bun install"],
      buildCmd: "bunx tsc --noEmit",
      testCmd: "bunx vitest run --reporter=json",
      testParser: "vitest-json",
      stubBody: 'throw new Error("submigrate: not implemented")',
      oracleFile: "submigrate_oracle.ts",
      oracleCmd: "bun submigrate_oracle.ts",
    }),
  errorPattern: /^(\S+\.tsx?)\((\d+),(\d+)\)/,
};

const PYTHON: Preset = {
  id: "python",
  testFramework: "pytest",
  layoutRules: [
    "A package directory named after the package at the workspace root (with __init__.py); tests in tests/test_<module>.py.",
    "Tests are plain pytest functions whose names start with test_ + the module's testNamePrefix.",
    "Standard library only. The oracle is submigrate_oracle.py at the workspace root.",
  ].join("\n"),
  toolchain: (packageName) =>
    ToolchainSpec.parse({
      language: "python",
      preset: "python",
      manifestFiles: {
        "pyproject.toml": '[project]\nname = "' + packageName + '"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = []\n',
      },
      setupCmds: [],
      // -x skips the .venv that uv creates inside the workspace.
      buildCmd: "python3 -m compileall -q -x [.]venv .",
      testCmd: "uv run --with pytest python -m pytest -q -rA",
      testParser: "pytest",
      stubBody: 'raise NotImplementedError("submigrate")',
      oracleFile: "submigrate_oracle.py",
      oracleCmd: "python3 submigrate_oracle.py",
    }),
  errorPattern: /File "(.+?\.py)", line (\d+)/,
};

export const PRESETS: Record<PresetId, Preset> = { go: GO, rust: RUST, typescript: TYPESCRIPT, python: PYTHON };

const ALIASES: Record<string, PresetId> = {
  go: "go",
  golang: "go",
  rust: "rust",
  rs: "rust",
  typescript: "typescript",
  ts: "typescript",
  python: "python",
  py: "python",
  python3: "python",
};

/** Case-insensitive; accepts aliases like "golang", "ts", "py". */
export function getPreset(language: string): Preset | undefined {
  const id = ALIASES[language.trim().toLowerCase()];
  return id ? PRESETS[id] : undefined;
}

const PRESET_FIELDS = ["setupCmds", "buildCmd", "testCmd", "testParser", "stubBody", "oracleFile", "oracleCmd"] as const;
const REQUIRED_FIELDS = ["buildCmd", "testCmd", "stubBody", "oracleFile", "oracleCmd"] as const;

function show(v: unknown): string {
  return typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v ?? null);
}

/** Lines of the [dependencies] table of a Cargo.toml (simple `name = ...` lines only). */
function cargoDependencyLines(toml: string): Array<{ name: string; line: string }> {
  const out: Array<{ name: string; line: string }> = [];
  let inDeps = false;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inDeps = line === "[dependencies]";
      continue;
    }
    if (!inDeps || !line || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (m) out.push({ name: m[1]!, line });
  }
  return out;
}

function mergeCargoToml(base: string, proposed: string, overrides: string[]): string {
  const have = new Set(cargoDependencyLines(base).map((d) => d.name));
  const add: string[] = [];
  for (const dep of cargoDependencyLines(proposed)) {
    if (have.has(dep.name)) continue;
    if (RUST_DEPENDENCY_ALLOWLIST.includes(dep.name)) {
      add.push(dep.line);
      have.add(dep.name);
      overrides.push("Cargo.toml: added allowed dependency " + dep.name);
    } else {
      overrides.push("Cargo.toml: dropped dependency " + dep.name + " (not in the allowlist)");
    }
  }
  if (add.length === 0) return base;
  return base.replace(/\[dependencies\]\n((?:[^\[\n][^\n]*\n)*)/, (_m, body: string) => "[dependencies]\n" + body + add.join("\n") + "\n");
}

/**
 * Merge Savant's proposed toolchain with our preset (SPEC §11.2).
 * Preset commands and manifests win; every change is listed in `overrides` (log each as a `log` event).
 */
export function mergeToolchain(
  language: string,
  proposed: Partial<ToolchainSpec> | undefined,
  packageName: string,
): { spec: ToolchainSpec; overrides: string[] } {
  const p = proposed ?? {};
  const preset = getPreset(language);
  const overrides: string[] = [];

  if (!preset) {
    for (const f of REQUIRED_FIELDS) {
      const v = p[f];
      if (typeof v !== "string" || v.trim() === "") {
        throw new Error("toolchain for \"" + language + "\" is missing " + f + " (no preset exists for this language)");
      }
    }
    const parser = TestParserId.safeParse(p.testParser);
    if (p.testParser !== undefined && !parser.success) overrides.push("testParser: " + show(p.testParser) + " is unknown → \"exit-code\"");
    const spec = ToolchainSpec.parse({
      ...p,
      language: p.language?.trim() ? p.language : language,
      preset: undefined,
      testParser: parser.success ? parser.data : "exit-code",
    });
    delete (spec as { preset?: unknown }).preset;
    return { spec, overrides };
  }

  const base = preset.toolchain(packageName);
  for (const f of PRESET_FIELDS) {
    const v = p[f];
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(base[f])) {
      overrides.push(f + ": " + show(v) + " → " + show(base[f]) + " (preset " + preset.id + ")");
    }
  }

  const manifests: Record<string, string> = { ...base.manifestFiles };
  for (const [rel, content] of Object.entries(p.manifestFiles ?? {})) {
    const mine = base.manifestFiles[rel];
    if (mine === undefined) {
      overrides.push("manifest " + rel + ": dropped (preset " + preset.id + " allows only its own manifests)");
      continue;
    }
    if (preset.id === "rust" && rel === "Cargo.toml") {
      manifests[rel] = mergeCargoToml(mine, content, overrides);
    } else if (content !== mine) {
      overrides.push("manifest " + rel + ": replaced by the preset's version");
    }
  }
  return { spec: { ...base, manifestFiles: manifests }, overrides };
}
