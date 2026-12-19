// Work order builder (SPEC §14.6, PLAN 3.1). Pure builder + a loader that reads the run folder.
import fs from "node:fs";
import type { FeatureIR, ModuleSpec, WorkOrder } from "@submigrate/schemas";
import { workOrderText, type TaskFile, type WorkOrderParts } from "../llm/prompts-lower";
import type { Run } from "../run";
import { safeJoin } from "../util/paths";

/** Target ~5K est. tokens; hard cap 20K (SPEC §14.6). Original source is inlined only up to 12K. */
export const WORK_ORDER_TARGET_TOKENS = 5_000;
export const WORK_ORDER_HARD_CAP_TOKENS = 20_000;
export const WORK_ORDER_SOURCE_TOKENS = 12_000;

/** Same rough estimate as the Savant client (4 chars per token). */
const est = (s: string): number => Math.ceil(s.length / 4);

export interface BuildWorkOrderInput {
  ir: FeatureIR;
  moduleId: string;
  wave: number;
  /** Current content of the module's target file (the stub). */
  stub: string;
  /** Content of the module's test file. */
  testFile: string;
  /** Original source files named by module.sourceFiles (missing ones are simply left out). */
  sources: readonly TaskFile[];
  /** Names to list when the test file is dropped; extracted from testFile when omitted. */
  testNames?: readonly string[];
  /** Override the caps (tests). */
  hardCapTokens?: number;
  sourceInlineTokens?: number;
}

export interface BuiltWorkOrder extends WorkOrder {
  /** What was dropped to fit the cap, in order: "source" first, then "tests". */
  dropped: ("source" | "tests")[];
}

/** Names of tests in a test file (Go, Python, Rust and JS/TS styles). Best effort, in file order. */
export function extractTestNames(testFile: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (n: string | undefined): void => {
    if (n && !seen.has(n)) {
      seen.add(n);
      names.push(n);
    }
  };
  const lines = testFile.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    add(/^func (Test\w+)\s*\(/.exec(l)?.[1]);
    add(/^\s*(?:async\s+)?def (test\w*)\s*\(/.exec(l)?.[1]);
    add(/\b(?:it|test)(?:\.\w+)?\(\s*(['"`])(.+?)\1/.exec(l)?.[2]);
    if (/^\s*#\[(?:tokio::)?test\b/.test(l)) {
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        const m = /^\s*(?:pub\s+)?(?:async\s+)?fn (\w+)/.exec(lines[j]!);
        if (m) {
          add(m[1]);
          break;
        }
      }
    }
  }
  return names;
}

function findModule(ir: FeatureIR, id: string): ModuleSpec {
  const m = ir.modules.find((x) => x.id === id);
  if (!m) throw new Error("module not in blueprint: " + id);
  return m;
}

export function buildWorkOrder(i: BuildWorkOrderInput): BuiltWorkOrder {
  const mod = findModule(i.ir, i.moduleId);
  const hardCap = i.hardCapTokens ?? WORK_ORDER_HARD_CAP_TOKENS;
  const sourceCap = i.sourceInlineTokens ?? WORK_ORDER_SOURCE_TOKENS;
  const dependencies = mod.dependsOn.map((id) => {
    const d = findModule(i.ir, id);
    return { id: d.id, targetPath: d.targetPath, publicSignatures: d.publicSignatures };
  });
  const base: WorkOrderParts = {
    module: mod,
    wave: i.wave,
    allowedWritePaths: [mod.targetPath],
    globalTypes: i.ir.globalTypes,
    crossLanguageShiftNotes: i.ir.crossLanguageShiftNotes,
    dependencies,
    stub: i.stub,
    testFile: i.testFile,
    sources: i.sources,
  };

  const dropped: ("source" | "tests")[] = [];
  const sourceTokens = i.sources.reduce((n, f) => n + est(f.content), 0);
  let parts = base;
  if (sourceTokens > sourceCap) {
    const { sources: _omit, ...rest } = parts;
    parts = rest;
    dropped.push("source");
  }
  let text = workOrderText(parts);
  if (est(text) > hardCap && parts.sources !== undefined && parts.sources.length > 0) {
    const { sources: _omit, ...rest } = parts;
    parts = rest;
    dropped.push("source");
    text = workOrderText(parts);
  }
  if (est(text) > hardCap) {
    const { testFile: _omit, ...rest } = parts;
    parts = { ...rest, testNames: i.testNames ?? extractTestNames(i.testFile) };
    dropped.push("tests");
    text = workOrderText(parts);
  }
  return { moduleId: mod.id, wave: i.wave, text, estTokens: est(text), allowedWritePaths: [mod.targetPath], dropped };
}

async function readOptional(root: string, rel: string): Promise<string | undefined> {
  try {
    return await fs.promises.readFile(safeJoin(root, rel), "utf8");
  } catch {
    return undefined;
  }
}

/** Build a module's work order from the run folder: stub + tests from workspace/, original source from the input repo. */
export async function loadWorkOrder(run: Run, ir: FeatureIR, moduleId: string, wave: number): Promise<BuiltWorkOrder> {
  const mod = findModule(ir, moduleId);
  const ws = run.path("workspace");
  const [stub, testFile] = await Promise.all([readOptional(ws, mod.targetPath), readOptional(ws, mod.testPath)]);
  const sources: TaskFile[] = [];
  for (const rel of mod.sourceFiles) {
    const content = await readOptional(run.state.input.sourceDir, rel);
    if (content !== undefined) sources.push({ path: rel, content });
  }
  return buildWorkOrder({ ir, moduleId, wave, stub: stub ?? "", testFile: testFile ?? "", sources });
}
