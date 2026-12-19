# Go reference sheet (Go 1.22+)

Workspace rules: go.mod says `go 1.22`. Allowed: generics, `slices`, `maps` (Clone, Equal, Copy, DeleteFunc), `cmp`, builtins `min` `max` `clear`, `for i := range n`, per-iteration loop variables, `errors.Join`, `strings.Cut` / `CutPrefix`. NOT allowed (need 1.23+): range-over-func, `iter`, `maps.Keys`, `slices.Collect`, `slices.Sorted`. Standard library only unless told otherwise. An unused import or unused local variable is a compile error. `go test` also runs vet: a bad `Printf` verb or `string(someInt)` fails the build.

## 1. Package layout and naming

- One directory = one package. Library at the module root: `go.mod` (`module jmespath`), `lexer.go`, `parser.go`, `interpreter.go`, all `package jmespath`. Executables: `cmd/<name>/main.go` (`package main`). Private packages: `internal/<name>/`. Fixtures: `testdata/` (ignored by the go tool).
- Python module → Go file(s) in the same package. Import cycles are illegal: merge cyclic Python modules into one package; never split one Python module across packages.
- Files: lower_snake `.go`, tests `_test.go`. Identifiers: MixedCaps, never snake_case. Exported = capitalised first letter; export only the locked target API, keep helpers unexported.
- `parse_expr` → `parseExpr` / `ParseExpr`. Acronyms keep case: `ID`, `URL`, `JSON`, `AST`, `userID`. Constructors: `NewParser(...)`. Getters have no `Get` prefix. Short receiver names (`p *Parser`), consistent across a type. No stutter: `jmespath.JMESPathError` → `jmespath.Error`.
- No overloading, default arguments, keyword arguments, classes, inheritance or exceptions. Replace with: distinct function names, an options struct or variadic `...Option`, structs + methods + interfaces, struct embedding, `(T, error)` returns.
- Pointer receivers when a method mutates or the struct is large; if any method needs a pointer receiver use pointer receivers for all. A `T` value only has value-receiver methods; `*T` has both.
- `@staticmethod` → plain function. `@classmethod` factory → `NewX`. `@property` → method. `__repr__`/`__str__` → `String() string`. `__eq__` → `Equal(other T) bool`. Module constants → `const`; module-level dict/list tables → package-level `var` initialised in the declaration or `init()`.
- `while c:` → `for c { }`. Only `for` exists. `switch` has no fall-through. `break` inside `switch`/`select` inside a `for` leaves only the switch: use a label (`loop: for ... { switch ... { case x: break loop } }`).

## 2. Error handling

- `error` is an interface with `Error() string`. Fallible functions return `(T, error)`; check at once: `if err != nil { return zero, err }`. Never ignore errors silently (`_ =` only with a reason).
- Add context with `fmt.Errorf("parse %q: %w", s, err)`. Test with `errors.Is(err, ErrX)` (sentinel / value) and `errors.As(err, &target)` (type; `target` is a pointer to a variable of the error type). Never compare wrapped errors with `==` or type-assert them.
- Sentinels: `var ErrEmpty = errors.New("empty expression")`. Custom type: struct with `Error()` (pointer receiver) and `Unwrap() error`. Python exception class hierarchy → one error struct with a `Kind` field (or a few structs) + helper predicates; `except FooError` → `errors.As` or `Kind` check.
- `panic` only for programmer bugs and "unreachable". Python's `raise` for bad input is an error return, not a panic. Convert a panic at a boundary: `defer func() { if r := recover(); r != nil { err = fmt.Errorf("internal: %v", r) } }()` with a named result `err`. `recover` works only directly inside a deferred function.
- Typed-nil trap: `var p *MyErr; return p` from a function returning `error` is a NON-nil error. Return literal `nil`.
- `try/finally`, `with` → `defer` (LIFO, runs at function exit, not block exit). `errors.Join(a, b)` combines errors. If tests compare message text, keep the Python message byte for byte (convention says lower-case, no trailing period, but identical text wins).

```go
type Kind string

const (
	KindParse Kind = "parse"
	KindType  Kind = "type"
)

var ErrEmpty = errors.New("empty expression")

// Error is the one error type of the package; Kind replaces the Python class hierarchy.
type Error struct {
	Kind    Kind
	Pos     int
	Message string
	Err     error // optional cause
}

func (e *Error) Error() string { return fmt.Sprintf("%s error at %d: %s", e.Kind, e.Pos, e.Message) }
func (e *Error) Unwrap() error { return e.Err }

func newError(kind Kind, pos int, format string, args ...any) error {
	return &Error{Kind: kind, Pos: pos, Message: fmt.Sprintf(format, args...)}
}

// kindOf is how an oracle maps any error to an errorCategory string.
func kindOf(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return string(e.Kind)
	}
	return "internal"
}
```

## 3. Data modelling for dynamic data

- Decoded JSON / "any Python value": `any` (alias of `interface{}`). Mapping: `None`→`nil`, `bool`→`bool`, `str`→`string`, `int/float`→`float64` (or `json.Number`, see §4), `list`→`[]any`, `dict`→`map[string]any`. Tuples → structs or `[N]T`. Sets → `map[T]struct{}`. Dict with non-string keys → `map[K]V` where `K` is comparable (not slice/map/func); Python tuple key → struct or array key.
- Inspect with a type switch or a comma-ok assertion: `s, ok := v.(string)`. The one-value form `v.(string)` panics on mismatch. `isinstance` → type switch; `hasattr/getattr` → interface method check `v.(interface{ Name() string })`.
- `==` on two `any` values PANICS at run time if both hold the same uncomparable dynamic type (slice, map, func). `reflect.DeepEqual` is slow and treats nil slice ≠ empty slice and `int(1)` ≠ `float64(1)`; write a small `jsonEqual` instead (below).
- Tagged node types (ASTs): either one struct `type Node struct { Type string; Value any; Children []*Node }` (closest to Python dict nodes, easiest to port), or an interface with one struct per kind and a type switch. Pick one and keep it uniform.
- Closed set of variants: `type Kind int` + `const ( KindA Kind = iota; KindB )` + a `String()` method. Interfaces are satisfied implicitly; keep them small and define them where used.
- Zero values: `0`, `""`, `false`, `nil` (pointers, slices, maps, interfaces, funcs). Python `None` default → `*T` or `any`, or a separate `ok bool`; do not use `0`/`""` as "missing" if they are valid values. Optional field: `*int`. Map lookup: `v, ok := m[k]`; `d.get(k, dflt)` → `if v, ok := m[k]; ok {...} else {dflt}`.

```go
// isFalse is JMESPath's rule (null, false, "", [], {} are false; numbers never are).
// Port the SOURCE's exact truthiness rule instead of Go-guessing: Python's also treats 0 and 0.0 as false.
func isFalse(v any) bool {
	switch x := v.(type) {
	case nil:
		return true
	case bool:
		return !x
	case string:
		return x == ""
	case []any:
		return len(x) == 0
	case map[string]any:
		return len(x) == 0
	}
	return false
}

// jsonEqual compares decoded JSON without panicking; numbers are compared by value.
func jsonEqual(a, b any) bool {
	switch x := a.(type) {
	case float64:
		y, ok := b.(float64)
		return ok && x == y
	case []any:
		y, ok := b.([]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for i := range x {
			if !jsonEqual(x[i], y[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for k, xv := range x {
			yv, ok := y[k]
			if !ok || !jsonEqual(xv, yv) {
				return false
			}
		}
		return true
	}
	return a == b // nil, bool, string are comparable
}
```

## 4. JSON and number pitfalls

- `json.Unmarshal` into `any` decodes EVERY number as `float64`: integers above 2^53 silently lose precision (`9007199254740993` → `9.007199254740992e+15`) and Python's `1` vs `1.0` distinction vanishes. When ints matter use `dec := json.NewDecoder(r); dec.UseNumber()`: numbers become `json.Number` (a `string` type; `.Int64()`, `.Float64()`, `.String()`). A `json.Number` re-marshals as its original text (`1.0` stays `1.0`). Integer test: `!strings.ContainsAny(string(n), ".eE")`. With `UseNumber` your type switches need a `json.Number` case instead of `float64`; decide once, library-wide.
- Output formatting: `json.Marshal(float64(1))` → `1` (Python `json.dumps(1.0)` → `1.0`). Go switches to exponent at ≥1e21 / <1e-6 (`1e+21`, `1e-7`); Python at ≥1e16 / <1e-4 (`1e+16`, `1e-05`). So compare parsed values, never JSON text. `fmt.Println(1000000.0)` prints `1e+06`; for plain decimals use `strconv.FormatFloat(f, 'f', -1, 64)` (shortest round-trip), `'g'` for exponent form. `%v` of `float64(3)` is `3`, `%.1f` is fixed.
- `NaN` and `±Inf` make `Marshal` fail (`json: unsupported value`); Python emits `NaN`/`Infinity`.
- `Marshal` sorts map keys bytewise; Python keeps insertion order. When key order is observable (`keys()`, `json.dumps` without `sort_keys`), carry an explicit ordered representation (`type Object struct { Keys []string; Vals map[string]any }`) and decode with `dec.Token()` to record the order. `map` range order is random on purpose.
- `Marshal` escapes `<` `>` `&` as `\u003c` etc.: use `enc := json.NewEncoder(w); enc.SetEscapeHTML(false)` (`Encode` appends `\n`). Non-ASCII is written as raw UTF-8 (Python's default `ensure_ascii=True` writes `\u00e9`). Invalid UTF-8 → U+FFFD; a lone surrogate escape in input → U+FFFD.
- nil slice → `null`, empty slice → `[]`, nil map → `null`; `[]byte` → base64 string. Always `make([]T, 0)` for results that must print `[]`.
- Struct tags: `json:"name,omitempty"`, `json:"-"`. `omitempty` drops `0`, `false`, `""`, `nil`, empty slices/maps: never use it on a value that may legitimately be one of those. Unexported fields are skipped. Decoding matches keys case-insensitively. `dec.DisallowUnknownFields()` is strict. Duplicate keys: last wins (same as Python).
- Trailing data: `Unmarshal` errors; a `Decoder` reads one value and leaves the rest. Large ints: `strconv.ParseInt(s, 10, 64)` errors on overflow, no big ints without `math/big`. `int(f)` truncates toward zero (like Python `int()`); out-of-range or NaN is implementation-defined.

```go
// decodeJSON decodes exactly one JSON value, keeping numbers as json.Number.
func decodeJSON(r io.Reader) (any, error) {
	dec := json.NewDecoder(r)
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("trailing data after JSON value")
	}
	return v, nil
}
```

## 5. Strings, bytes, runes, Unicode

- `string` = immutable bytes (normally UTF-8). `len(s)` is BYTES, `s[i]` is a `byte`, `s[a:b]` slices BYTES. Python `len(s)` / `s[i]` / `s[a:b]` are by code point. Convert: `r := []rune(s)`, then `len(r)`, `r[i]`, `string(r[a:b])`. Count only: `utf8.RuneCountInString(s)`. ASCII-only inputs may use byte indexing, but a lexer for arbitrary text should use `[]rune` or `utf8.DecodeRuneInString`.
- `for i, r := range s` yields byte offset `i` and rune `r` (invalid bytes → `utf8.RuneError` width 1). `'a'` is a rune (`int32`), `"a"` a string. `s[i] == 'a'` is fine for ASCII. `string(rune)` is correct; `string(65)` (an int) is a vet error: use `strconv.Itoa`.
- Surrogate pairs: Go has none. `encoding/json` joins `\ud83d\ude00` into one rune. JS/Java-style length: `len(utf16.Encode([]rune(s)))`. Python allows lone surrogates in `str`; Go cannot represent them.
- Byte-wise `<` on strings equals code-point order (UTF-8 property), same as Python. Case-insensitive compare: `strings.EqualFold`; `casefold()` ≈ `strings.ToLower`.
- Builders: `var sb strings.Builder; sb.WriteString(x); sb.String()` (`+=` in loops is quadratic). `str.split()` → `strings.Fields`; `split(sep)` → `strings.Split` (`Split("", ",")` is `[""]`, like Python); `strip()` → `strings.TrimSpace`; `lstrip("ab")` → `strings.TrimLeft(s, "ab")` (a CUTSET, not a prefix); prefix removal → `strings.TrimPrefix / CutPrefix`; `in` → `strings.Contains`; `find` → `strings.Index` (byte offset, -1 if absent); `join` → `strings.Join(parts, sep)`.
- Quoting: `%q` / `strconv.Quote` give Go syntax, not Python `repr`. For JSON text use `json.Marshal(s)`. Raw strings use backticks (no escapes).
- Parsing numbers: `strconv.Atoi`, `strconv.ParseInt(s, 10, 64)`, `strconv.ParseFloat(s, 64)` all return errors; they reject spaces and `1_000` (Python's `int()` accepts both). `unicode.IsDigit` ≈ `str.isdecimal`; `unicode.IsLetter`, `unicode.IsSpace` are Unicode-aware; `'0' <= r && r <= '9'` is ASCII only.
- `regexp` is RE2: no backreferences, no lookahead/lookbehind. `re.match` anchors at the start (add `^`). Replacement template uses `$1` / `${name}` instead of `\1`. Compile once at package level with `regexp.MustCompile`. Python `\d` is Unicode by default, Go's is ASCII.

## 6. Maps and slices

- nil vs empty: `var s []int` (nil) and `[]int{}` both have `len 0` and accept `append`; they differ in `== nil`, JSON (`null` vs `[]`) and `reflect.DeepEqual`. Test emptiness with `len(s) == 0`. A nil map reads fine but WRITING PANICS: `m := make(map[string]any)`.
- `append` may or may not reuse the backing array: always `s = append(s, x)`. Sub-slices ALIAS: `b := a[1:3]` shares memory (Python `a[1:3]` copies). Copy with `slices.Clone(a)` or `append([]T(nil), a...)`; limit capacity with `a[1:3:3]`. `maps.Clone(m)` is shallow; deep copy is manual. Assigning a struct or array copies it; slices, maps, pointers share.
- Index out of range panics (Python `IndexError`). Negative indexes are not supported: `s[len(s)-1]` and normalise Python-style negatives by hand (`if i < 0 { i += len(s) }`, then bounds-check). Python slicing never raises; Go slicing out of bounds panics: clamp first. Stack pop: `x := s[len(s)-1]; s = s[:len(s)-1]`.
- `range` over a slice yields a COPY of each element; mutate via `s[i]`. `m[k].field = v` does not compile for struct values: store pointers or copy–modify–store back. Deleting from a map while ranging is safe.
- Map iteration order is randomised every run. Python dicts keep insertion order. For deterministic output collect keys, `slices.Sort(keys)` (`maps.Keys` is 1.23, avoid), or keep an explicit order slice.
- Sorting: `sort.Slice` and `slices.SortFunc` are NOT stable; Python `sorted` / `list.sort` are. Use `sort.SliceStable` or `slices.SortStableFunc(xs, func(a, b T) int { return cmp.Compare(a.k, b.k) })`. `reverse=True` in Python keeps equal elements in original order: flip the arguments (`cmp.Compare(b.k, a.k)`), do not reverse afterwards. `cmp.Compare` on floats orders NaN first; strings compare bytewise.
- Useful: `slices.Contains / Index / Reverse / Equal / Insert / Delete / Max / BinarySearch`, `maps.Equal`, `clear(m)`, `min(a, b)` / `max(a, b)` (builtins). Python `x in list` → `slices.Contains`; `x in dict` → `_, ok := m[x]`.

```go
func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
```

## 7. Testing conventions

- Tests live next to the code: `lexer_test.go` in `package jmespath` (internal tests, can call unexported functions). `package jmespath_test` is the black-box alternative and sees only the exported API. `func TestXxx(t *testing.T)`; helpers call `t.Helper()`; `t.Errorf` continues, `t.Fatalf` stops this test. No assertion library: compare with `==`, `slices.Equal`, `maps.Equal`, `reflect.DeepEqual` or `jsonEqual`.
- Table-driven tests with named subtests replace `@pytest.mark.parametrize`. Fixtures: `os.ReadFile("testdata/cases.json")` (cwd is the package dir). `t.TempDir()` replaces `tmp_path`. `pytest.raises(X)` → `err != nil` + `errors.As(err, &target)`. Run: `go test -count=1 ./...`, one test `go test -run 'TestFoo/case_name'` (spaces in names become `_`), machine output `go test -json`.
- A panic in one test kills the whole test binary and hides all other results. If the workspace has `submigrate_guard_test.go`, start EVERY `Test` function with `defer submigrateGuard(t)`.

```go
func TestFloorDiv(t *testing.T) {
	tests := []struct {
		name       string
		a, b, want int
	}{
		{"positive", 7, 2, 3},
		{"negative dividend", -7, 2, -4},
		{"negative divisor", 7, -2, -4},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := floorDiv(tc.a, tc.b); got != tc.want {
				t.Errorf("floorDiv(%d, %d) = %d, want %d", tc.a, tc.b, got, tc.want)
			}
		})
	}
}
```

## 8. Porting from Python: common traps

1. **Truthiness.** Go has none: `if x` needs a `bool`. Python falsy values are `None 0 0.0 "" [] {} ()` and `False`. Translate each `if not x` by the static type: `x == nil`, `x == 0`, `x == ""`, `len(x) == 0`. For dynamic values write one helper (`isFalse` above).
2. **Integer division and modulo.** Python `//` floors, `%` takes the sign of the divisor: `-7 // 2 == -4`, `-7 % 3 == 2`. Go `/` truncates, `%` takes the sign of the dividend: `-7 / 2 == -3`, `-7 % 3 == -1`. Use `floorDiv` / `floorMod` below. Python `/` is always float: `float64(a) / float64(b)`. Integer divide by zero PANICS in Go (float gives `±Inf`/NaN); Python raises `ZeroDivisionError`.
3. **Overflow.** Python ints are unbounded; Go `int` wraps silently (64-bit). Use `math/big` if the source relies on big ints. `uint` subtraction underflows to a huge number.
4. **Round and floor.** Python `round(2.5)` = 2 (banker's), `math.Round(2.5)` = 3: use `math.RoundToEven`. `math.Floor` returns `float64` (Python returns `int`). `math.NaN() != math.NaN()` (same as Python).
5. **Bool is not int; int is not float.** Python `True == 1 == 1.0` and they hash equal. In Go `any(1) != any(1.0)` and `any(true) != any(1)`. Decide a numeric representation (`float64` or `json.Number`) and normalise before comparing or using as map keys.
6. **None vs zero values** (§3). **Dict ordering** (§4, §6). **Aliasing**: Python lists/dicts are references, `a[:]` copies; Go slices alias, `a[:]` does not copy (§6).
7. **Mutable default arguments** (`def f(x=[])`) are a Python quirk. Go has no defaults: take a `nil` pointer/slice and create a fresh value inside. Do not reproduce the shared-state bug unless a test depends on it.
8. **Exceptions vs errors.** `raise` → `return ..., err`; every caller must propagate. `try/except/else/finally` → `if err != nil` + `defer`. Python exceptions inside generators/iterators have no Go equivalent: return `([]T, error)`.
9. **Dynamic access.** `obj[key]`, `getattr`, `isinstance`, duck typing → type switch on `any`, small interfaces, or a `map[string]func(...)` dispatch table (the closest port of "method name → handler" `getattr(self, "visit_" + type)`).
10. **Generators / `yield`** → return a slice, accept a callback `func(T) bool`, or use a channel (avoid goroutines unless required). **Decorators / `lru_cache`** → wrapper function / `map` + `sync.Mutex`. **Import-time side effects** in `__init__.py` / module bodies → package-level `var x = ...` or `func init()` (runs once, dependency order).
11. **Shadowing.** `x, err := f()` inside an inner block creates NEW variables; the outer `err` stays unchanged. Use `=` with predeclared variables when you mean assignment. Closures capture variables by reference (like Python), but since Go 1.22 each loop iteration has its own loop variable, so the Python late-binding bug does not occur.
12. **Strings** are bytes (§5); `str` ↔ `bytes` distinction maps to `string` vs `[]byte` + `utf8.Valid`. `str(x)` → `fmt.Sprint(x)` (floats print `1e+06`, not `1000000.0`), `f"{x!r}"` → `%q` / `%#v`.
13. **Recursion**: Python's limit is ~1000 frames (`RecursionError`); Go stacks grow to 1 GB, so deep input does not fail the same way. If a test expects a depth error, count depth explicitly.

```go
func floorDiv(a, b int) int { // b != 0; Python a // b
	q := a / b
	if a%b != 0 && (a < 0) != (b < 0) {
		q--
	}
	return q
}

func floorMod(a, b int) int { // b != 0; Python a % b
	r := a % b
	if r != 0 && (r < 0) != (b < 0) {
		r += b
	}
	return r
}
```

## 9. Program skeleton: JSON on stdin, JSON on stdout

```go
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"
)

type request struct {
	Iterations int `json:"iterations"`
	Vectors    []struct {
		ID   string `json:"id"`
		Op   string `json:"op"`
		Args []any  `json:"args"`
	} `json:"vectors"`
}

func call(op string, args []any) (any, error) { // replace: call into the library
	return nil, errors.New("unknown op " + op)
}

func main() {
	var req request
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		fmt.Fprintln(os.Stderr, "bad input:", err) // logs go to stderr, never stdout
		os.Exit(1)
	}
	runAll := func() []map[string]any {
		out := make([]map[string]any, 0, len(req.Vectors))
		for _, v := range req.Vectors {
			res := map[string]any{"id": v.ID}
			val, err := call(v.Op, v.Args)
			if err != nil {
				res["ok"], res["errorCategory"], res["errorMessage"] = false, "internal", err.Error()
			} else {
				res["ok"], res["value"] = true, val // "value": null must survive: no omitempty
			}
			out = append(out, res)
		}
		return out
	}
	var results []map[string]any
	start := time.Now() // monotonic clock
	for i := 0; i < max(req.Iterations, 1); i++ {
		if r := runAll(); i == 0 {
			results = r
		}
	}
	elapsedMs := float64(time.Since(start).Microseconds()) / 1000
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(map[string]any{"results": results, "iterations": req.Iterations, "elapsedMs": elapsedMs})
}
```
