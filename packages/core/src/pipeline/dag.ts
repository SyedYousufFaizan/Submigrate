// Module graph checks and wave computation (SPEC §13.1, §13.3).
import type { FeatureIR, ModuleSpec } from "@submigrate/schemas";
import { unsafePathReason } from "../llm/fileblocks";

export class DagError extends Error {
  override name = "DagError";
}

type Mod = Pick<ModuleSpec, "id" | "dependsOn">;

/** One dependency cycle as ["a", "b", "a"], or null. Unknown dependency ids are ignored here. */
export function findCycle(modules: ReadonlyArray<Mod>): string[] | null {
  const byId = new Map(modules.map((m) => [m.id, m]));
  const state = new Map<string, 1 | 2>(); // 1 = on the current path, 2 = finished
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dep)) continue;
      const s = state.get(dep);
      if (s === 1) return [...stack.slice(stack.indexOf(dep)), dep];
      if (s === undefined) {
        const c = visit(dep);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const m of modules) {
    if (state.get(m.id) === undefined) {
      const c = visit(m.id);
      if (c) return c;
    }
  }
  return null;
}

/**
 * Waves by Kahn's algorithm: wave 0 = modules with no dependencies, wave n = modules whose
 * dependencies are all in earlier waves. Module order of the IR is kept inside each wave.
 * Throws DagError on an unknown dependency or a cycle.
 */
export function computeWaves(modules: ReadonlyArray<Mod>): string[][] {
  const ids = new Set(modules.map((m) => m.id));
  for (const m of modules) {
    for (const dep of m.dependsOn) {
      if (!ids.has(dep)) throw new DagError("module " + m.id + " depends on unknown module " + dep);
    }
  }
  const cycle = findCycle(modules);
  if (cycle) throw new DagError("dependency cycle: " + cycle.join(" → "));
  const done = new Set<string>();
  const waves: string[][] = [];
  let left = modules.map((m) => m);
  while (left.length > 0) {
    const ready = left.filter((m) => m.dependsOn.every((d) => done.has(d)));
    if (ready.length === 0) throw new DagError("dependency cycle among: " + left.map((m) => m.id).join(", "));
    waves.push(ready.map((m) => m.id));
    for (const m of ready) done.add(m.id);
    left = left.filter((m) => !done.has(m.id));
  }
  return waves;
}

function dupes(values: string[]): string[] {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) out.add(v);
    seen.add(v);
  }
  return [...out];
}

/** Wave index of every module id. */
export function waveOf(waves: ReadonlyArray<ReadonlyArray<string>>): Record<string, number> {
  const out: Record<string, number> = {};
  waves.forEach((w, i) => w.forEach((id) => (out[id] = i)));
  return out;
}

export interface ModuleLimits {
  min: number;
  max: number;
}

/**
 * Code checks on the module list (SPEC §13.1). Returns readable error lines; [] means valid.
 * Checked: 3–12 modules, unique ids / targetPaths / testPaths / testNamePrefixes, safe relative paths,
 * targetPath ≠ testPath, every dependsOn id exists, no cycle, no global-type file equal to a module file.
 */
export function validateModules(
  ir: Pick<FeatureIR, "modules" | "globalTypes">,
  limits: ModuleLimits = { min: 3, max: 12 },
): string[] {
  const errors: string[] = [];
  const mods = ir.modules;
  if (mods.length < limits.min || mods.length > limits.max) {
    errors.push("expected " + limits.min + "–" + limits.max + " modules, got " + mods.length);
  }
  for (const [what, vals] of [
    ["module id", mods.map((m) => m.id)],
    ["targetPath", mods.map((m) => m.targetPath)],
    ["testPath", mods.map((m) => m.testPath)],
    ["testNamePrefix", mods.map((m) => m.testNamePrefix)],
  ] as const) {
    for (const d of dupes([...vals])) errors.push("duplicate " + what + ": " + d);
  }
  const paths = new Set<string>();
  for (const m of mods) {
    for (const [what, p] of [["targetPath", m.targetPath], ["testPath", m.testPath]] as const) {
      const why = unsafePathReason(p);
      if (why) errors.push("module " + m.id + " " + what + " " + JSON.stringify(p) + ": " + why);
      paths.add(p);
    }
    if (m.targetPath === m.testPath) errors.push("module " + m.id + ": targetPath and testPath are the same file");
  }
  for (const g of ir.globalTypes) {
    const why = unsafePathReason(g.targetPath);
    if (why) errors.push("global type " + g.name + " targetPath " + JSON.stringify(g.targetPath) + ": " + why);
    if (paths.has(g.targetPath)) errors.push("global type " + g.name + " targetPath " + g.targetPath + " is also a module file");
  }
  const ids = new Set(mods.map((m) => m.id));
  for (const m of mods) {
    for (const dep of m.dependsOn) {
      if (dep === m.id) errors.push("module " + m.id + " depends on itself");
      else if (!ids.has(dep)) errors.push("module " + m.id + " depends on unknown module " + dep);
    }
  }
  const cycle = findCycle(mods);
  if (cycle) errors.push("dependency cycle: " + cycle.join(" → "));
  return errors;
}
