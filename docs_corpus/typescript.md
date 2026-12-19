# TypeScript reference sheet (TypeScript 5+, strict)

Workspace rules: ESM (`"type": "module"`), `strict` and `noUncheckedIndexedAccess` on, target ES2022, tests with vitest, build check `bunx tsc --noEmit`. Follow the workspace `tsconfig.json` for import style (extensionless `"./lexer"` with `moduleResolution: bundler`; `"./lexer.js"` with NodeNext). No `any` (use `unknown`), no `!` non-null assertions, no `enum` (string-literal unions instead), no default exports.

## 1. Layout and naming
- `src/<module>.ts` per Python module (same stem), `src/index.ts` re-exports the public API (`export { search } from "./search";` `export type { Node } from "./ast";`). Tests `test/<module>.test.ts`. Type-only imports: `import type { Node } from "./ast";`.
- `camelCase` functions and variables, `PascalCase` types and classes, `UPPER_SNAKE` constants, files lowercase. `type` for unions, `interface` for object shapes. `readonly` for fields that never change. Classes: `constructor(private readonly tokens: Token[]) {}` declares and assigns a field; `#name` is truly private. Default and optional parameters exist (`f(x: number, y = 0)`); many options → one options object.
- Circular imports work for functions used at call time but fail for top-level `const` used during module evaluation (ReferenceError, TDZ).

## 2. Error handling
- Throw `Error` subclasses; `instanceof` works for ES2015+ targets. `cause` chains like Python's `raise ... from`. In `catch (e)`, `e` is `unknown`: narrow it. No `else` clause on `try`; `finally` is the same as Python.

```ts
export class ParseError extends Error {
  constructor(message: string, readonly pos: number, options?: ErrorOptions) {
    super(message, options); // options.cause = the underlying error
    this.name = "ParseError";
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
```

## 3. Data modelling for dynamic data
- JSON value: `type Json = null | boolean | number | string | Json[] | { [key: string]: Json };`. Untrusted input is `unknown`: narrow with `typeof v === "string"`, `Array.isArray(v)`, and for objects `typeof v === "object" && v !== null` (`typeof null === "object"`). Custom guards: `(v: unknown): v is Record<string, unknown>`.
- AST nodes / class hierarchies → discriminated unions with a literal `type` tag and an exhaustive `switch` (the `never` check turns a missing case into a compile error). Python tuple → `readonly [A, B]`; dataclass → `interface` with `readonly` fields.
- `null` for JSON null, `undefined` for "absent". Use `??` (nullish) not `||` for defaults: `||` also replaces `0`, `""`, `false`. Optional chaining `a?.b?.[0]`.
- Plain objects are fixed-shape records. For dynamic keys use `Map<K, V>` / `Set<T>` (insertion order; keys by identity, so arrays/objects are not value keys: use `JSON.stringify(key)`). Object key order: integer-like keys (`"1"`, `"42"`) come first in ascending order, then the rest in insertion order, unlike Python dicts. `k in obj` also sees inherited names (`"toString"`): use `Object.hasOwn(obj, k)`; `obj["__proto__"] = x` changes the prototype: use a `Map`.

```ts
export type Node =
  | { type: "field"; name: string }
  | { type: "index"; index: number }
  | { type: "subexpression"; left: Node; right: Node };

function assertNever(x: never): never {
  throw new Error("unreachable: " + JSON.stringify(x));
}

export function describe(n: Node): string {
  switch (n.type) {
    case "field": return n.name;
    case "index": return "[" + n.index + "]";
    case "subexpression": return describe(n.left) + "." + describe(n.right);
    default: return assertNever(n);
  }
}
```

## 4. JSON and number pitfalls
- Every number is an IEEE-754 double: `1` and `1.0` are the same value, integers are exact only up to `Number.MAX_SAFE_INTEGER` (2^53-1): `JSON.parse("9007199254740993")` silently gives `9007199254740992`. `BigInt` (`123n`) is never produced by `JSON.parse`, `JSON.stringify` throws on it, and mixing `bigint` with `number` throws `TypeError`. If exact big ints or the int/float distinction matter, tokenise the text yourself or keep digits as strings.
- `JSON.stringify`: compact by default (`{"a":1}`, like Python's `separators=(",", ":")`), `(v, null, 2)` indents. `1.0` → `1`, `-0` → `0`, `NaN`/`Infinity` → `null`, `undefined` / functions are dropped from objects (`null` in arrays), `Map` / `Set` → `{}`. Non-ASCII is written raw. Exponent form starts at ≥1e21 and <1e-6 (Python: ≥1e16, <1e-4). Compare parsed values, not text.
- Parsing: `Number("")` is `0`, `Number("12px")` is `NaN`, `parseInt("12px")` is `12`: validate with a regex first when the source rejects bad input. `Number.isInteger`, `Number.isSafeInteger`, `Number.isNaN` (global `isNaN` coerces). Bitwise operators (`|`, `&`, `<<`) work on 32-bit ints: `x | 0` truncates AND wraps; use `Math.trunc`. `Object.is(-0, 0)` is false, `-0 === 0` is true.
- `Math.round` rounds halves toward +Infinity (`Math.round(2.5) === 3`, `Math.round(-2.5) === -2`); Python's `round` is banker's (`round(2.5) == 2`). `(0.1 + 0.2).toFixed(2)` returns a string.

## 5. Strings and Unicode
- A string is a sequence of UTF-16 code units: `"😀".length === 2`; `s[i]`, `charAt`, `slice` index code units and can cut a surrogate pair in half. Code points: `[...s]`, `Array.from(s)`, `for (const ch of s)`, `s.codePointAt(i)`, `String.fromCodePoint(cp)`. Python `len(s)` → `[...s].length`. Lone surrogates are allowed (like Python). UTF-8 bytes: `new TextEncoder().encode(s)` (lone surrogate → U+FFFD), `new TextDecoder().decode(bytes)`.
- `<` and `sort()` compare UTF-16 code units, which differs from Python's code-point order when astral characters meet U+E000–U+FFFF. `localeCompare` is locale-aware: do not use it to mimic Python ordering.
- `"a,b".split(",")` and `"".split(",")` (`[""]`) match Python; `split("")` splits code units. Python `split()` → `s.trim().split(/\s+/)` (then drop `""` for empty input). `replace(str, x)` replaces only the FIRST match: use `replaceAll`. `strip` → `trim`; `in` → `includes`; `find` → `indexOf` (-1); `s.at(-1)` and `slice(-3)` accept negatives, `substring` does not (avoid it and `substr`).
- Regex: `\d` is ASCII-only, use the `u` flag for `\p{L}` / code points; `re.match` → anchor with `^`; `re.sub` needs the `g` flag; backreference in replacement is `$1`; regex objects with `g` or `y` are stateful (`lastIndex`). `JSON.stringify(s)` gives a quoted, escaped literal.

## 6. Arrays, objects, maps
- `[10, 9, 1].sort()` sorts as STRINGS → `[1, 10, 9]`. Always pass a comparator: `(a, b) => a - b` (it returns a number, never a boolean). `sort` is stable (ES2019) and mutates; `toSorted` copies (Node 20+). Python `sorted(xs, key=k, reverse=True)` → `[...xs].sort((a, b) => cmp(k(b), k(a)))`.
- Arrays and objects are references. `const b = a` aliases; `[...a]` / `a.slice()` copy shallowly; `structuredClone(v)` copies deeply. `const` does not freeze.
- `a[-1]` is `undefined` (property `"-1"`): use `a.at(-1)`. Out-of-range reads return `undefined`, they never throw. `new Array(3)` has holes: `Array.from({ length: 3 }, () => 0)`; `arr.fill([])` shares ONE array. `delete arr[i]` leaves a hole: use `splice`. `slice(a, b)` clamps like Python.
- `for...of` iterates values (arrays, strings, Map, Set); `for...in` iterates keys including inherited: avoid. `forEach` cannot `break` and does not await. `Object.entries` follows the key-order quirk of §3.
- `===` on objects is identity; there is no built-in deep equality (use `isDeepStrictEqual` from `node:util` or write one). Never use `==` (coerces: `"1" == 1`, `null == undefined`).

## 7. Testing conventions (vitest)
- `import { describe, it, expect } from "vitest";` in `test/<module>.test.ts`. `it.each([[a, want], ...])("case %#", (a, want) => ...)` replaces parametrize. `toBe` (Object.is), `toEqual` (deep, ignores `undefined` fields), `toStrictEqual` (strict), `toBeCloseTo` for floats, `expect(() => f()).toThrow(ParseError)` (class or message regex), `await expect(p).rejects.toThrow()`.
- ESM has no `__dirname`: `readFileSync(new URL("./cases.json", import.meta.url), "utf8")`. Run `bunx vitest run`, JSON report `--reporter=json`, one test `-t "name"`.

```ts
import { describe, it, expect } from "vitest";

describe("floorDiv", () => {
  it.each([[7, 2, 3], [-7, 2, -4], [7, -2, -4]])("%i // %i == %i", (a, b, want) => {
    expect(floorDiv(a!, b!)).toBe(want);
  });
  it("throws a ParseError", () => {
    expect(() => { throw new ParseError("bad", 3); }).toThrow(ParseError);
  });
});
```

## 8. Porting from Python: common traps
1. **Truthiness.** JS falsy: `false 0 -0 0n "" null undefined NaN`. `[]`, `{}` and `"0"` are TRUTHY (falsy in Python except `"0"`). Write `xs.length === 0` explicitly; port the source's rule as one helper.
2. **Division.** `/` is always float. Python `//` → `Math.floor(a / b)`. `%` takes the sign of the dividend (`-7 % 3 === -1`; Python gives 2): `((a % b) + b) % b` for `b > 0`. Division by zero yields `Infinity` / `NaN`, no exception. Ints above 2^53 lose precision.
3. **None / missing.** `obj.missing` is `undefined`, never `KeyError` / `AttributeError`. Use `Object.hasOwn`, `Map.has`, or throw yourself when the source raises.
4. **Dict order** (§3): integer-like keys jump to the front; use `Map` when order is observable.
5. **Mutable default args** are not a JS problem (defaults are evaluated per call). Do not copy the shared-state bug.
6. **Exceptions**: same model; `catch (e: unknown)` and `instanceof` replace `except X`. `StopIteration` as control flow → `for...of` / return values.
7. **Dynamic access.** `getattr(o, name)` → `(o as Record<string, unknown>)[name]` or a dispatch table `Record<string, (n: Node) => Json>`. `isinstance(x, int)` → `typeof x === "number" && Number.isInteger(x)`; `isinstance(x, (list, tuple))` → `Array.isArray(x)`; Python `bool` is an `int`, JS `boolean` is not.
8. `x in list` → `list.includes(x)`; `k in dict` → `map.has(k)` / `Object.hasOwn(o, k)`; `sub in s` → `s.includes(sub)`. `range(n)` → `Array.from({ length: n }, (_, i) => i)`; `sum(xs)` → `xs.reduce((a, b) => a + b, 0)` (the `0` matters for empty input); `max([])` raises in Python, `Math.max()` gives `-Infinity`; `Math.max(...huge)` overflows the stack above ~100k items.
9. `this` is lost when a method is passed as a callback: use arrow functions or `.bind`. Use `const` / `let` only (never `var`).
10. `String(1.0)` is `"1"` (Python `"1.0"`); f-strings → template literals. Generators (`function*`, `yield`) work like Python's; prefer arrays for simplicity.
11. Stack depth is ~10k frames (`RangeError: Maximum call stack size exceeded`), not Python's ~1000.

```ts
export function floorDiv(a: number, b: number): number {
  return Math.floor(a / b); // Python a // b (b !== 0)
}
export function floorMod(a: number, b: number): number {
  const r = a % b;
  return r !== 0 && r < 0 !== b < 0 ? r + b : r; // Python a % b
}
export function codePointLength(s: string): number {
  return [...s].length; // Python len(s)
}
```
