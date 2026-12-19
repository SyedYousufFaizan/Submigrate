# Python reference sheet (Python 3.12+)

Workspace rules: Python 3.12+, standard library only (plus `pytest` for tests). Build check: `python3 -m compileall -q .`. Tests: `uv run --with pytest python -m pytest -q -rA`. Use type hints on public APIs, modern syntax (`X | None`, `list[int]`, `match`, `type Alias = ...`, `def f[T](x: T) -> T`).

## 1. Layout and naming
- Package directory `<pkg>/__init__.py` (re-export the public API and list it in `__all__`), one module per source module: `<pkg>/lexer.py`. Tests `tests/test_<module>.py` with `conftest.py` for shared fixtures; keep `pyproject.toml` minimal (`[tool.pytest.ini_options] pythonpath = ["."]` makes the package importable from the project root).
- `snake_case` functions, variables, modules; `PascalCase` classes; `UPPER_SNAKE` constants; `_leading` underscore = private by convention. Go `struct` + methods → class; Go/Rust interface or trait → `typing.Protocol` or ABC; Rust `enum` with data → dataclasses + union type (or `Enum` for plain variants); TS discriminated union → dataclasses + `match`.
- Circular imports fail at import time (`ImportError` / partially initialised module): import inside the function, or restructure. No overloading: use default arguments, keyword-only parameters (`def f(a, *, strict=False)`) or `functools.singledispatch`.

## 2. Error handling
- One base exception per library, subclasses for categories (the Python form of an error enum). Raise, do not return error values. Catch the narrowest class; never bare `except:`. `raise X(...) from e` chains the cause. `try/except/else/finally` and `with` (context managers) replace `defer` / RAII. `assert` is for invariants only (removed under `-O`).
- Go `errors.Is/As` and Rust `match Err(..)` → `except SubError as e`. Go `(T, bool)` / Rust `Option` → `T | None`. Custom exceptions must pass the message to `super().__init__`, otherwise `str(e)` is empty. `str(KeyError("a"))` is `"'a'"` (quoted).

```python
class LibError(Exception):  # base of every error raised by this package
    category = "internal"


class ParseError(LibError):
    category = "parse"

    def __init__(self, message: str, pos: int) -> None:
        super().__init__(f"{message} (at {pos})")
        self.pos = pos

```

## 3. Data modelling
- Records: `@dataclass(frozen=True, slots=True)` (value equality and hashing for free). Mutable defaults need `field(default_factory=list)`. JSON-shaped dicts: `TypedDict`. JSON type: `type Json = None | bool | int | float | str | list["Json"] | dict[str, "Json"]`. Plain variants: `enum.Enum` / `StrEnum`. Optional: `T | None` (use `is None`, not truthiness, when `0` / `""` / `[]` are valid values). Go zero values (`0`, `""`, `nil`) have no Python default: set explicit defaults.
- Structural pattern matching replaces type switches: `match node: case Field(name=n): ...; case Subexpression(left=l, right=r): ...; case _: raise AssertionError`. `isinstance(x, (int, float))` is True for `bool`: test `bool` first.

```python
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Field:
    name: str


@dataclass(frozen=True, slots=True)
class Subexpression:
    left: "Node"
    right: "Node"


type Node = Field | Subexpression


def describe(node: Node) -> str:
    match node:
        case Field(name=n):
            return n
        case Subexpression(left=l, right=r):
            return f"{describe(l)}.{describe(r)}"
```

## 4. JSON and number pitfalls
- `json.loads` keeps `1` as `int` and `1.0` as `float`; ints are unbounded (only int↔str conversion is limited to 4300 digits; `sys.set_int_max_str_digits`). `json.dumps` defaults: separators `", "` and `": "` (use `separators=(",", ":")` for compact), `ensure_ascii=True` (non-ASCII → `\uXXXX`; pass `False` for raw UTF-8), insertion key order, `allow_nan=True` (emits invalid `NaN` / `Infinity`; pass `False` to raise). Object keys come back as `str`; `dumps({1: "a"})` gives `{"1": "a"}`. Duplicate keys: last wins. `parse_float=Decimal` keeps exact decimals.
- `bool` is a subclass of `int`: `True == 1 == 1.0`, `isinstance(True, int)`, and `{1: "a", True: "b", 1.0: "c"}` has ONE key. If the source distinguishes them (JSON equality), compare `type` too.
- `/` is true division (`7 / 2 == 3.5`); `//` floors (`-7 // 2 == -4`); `%` takes the divisor's sign (`-7 % 3 == 2`); `int(-3.7) == -3` truncates; `math.floor` returns `int`; `round(2.5) == 2` (banker's; `round(x)` returns `int`). Float text is shortest round-trip: `1.0`, `1e+16`, `1e-05`; `float("nan") != float("nan")`. `int("1_000")` and `int(" 12 ")` succeed. Exact decimals: `decimal.Decimal` / `fractions.Fraction`.
- No overflow: ports of Go/Rust code that rely on wrapping (hashes, `uint32` maths) must mask: `(a * b) & 0xFFFFFFFF`; signed wrap needs an explicit sign adjustment.

## 5. Strings and Unicode
- `str` is a sequence of code points: `len("😀") == 1`; indexing and slicing are by code point. `bytes` (`b"abc"`) is separate; `s.encode("utf-8")` / `b.decode("utf-8")`; mixing raises `TypeError`. Go `len(s)` / `s[i]` (bytes) → encode first. Go `rune` → length-1 `str` (`ord`, `chr`). JS length → `len(s.encode("utf-16-le")) // 2`.
- Lone surrogates are legal in `str` (`"\ud800"`) but `.encode()` raises `UnicodeEncodeError` (use `errors="surrogatepass"` / `"replace"`). Comparison is by code point. `unicodedata.normalize("NFC", s)`, `s.casefold()`.
- `str.split()` (no argument) splits on whitespace runs and drops empties; `split(",")` does not. `strip("ab")` takes a CHARACTER SET; `removeprefix` / `removesuffix` take strings. `"".join(xs)` needs `str` items. `isdigit()` accepts superscripts; `isdecimal()` / `isascii()` are stricter. In `re`, `\d` and `\w` are Unicode unless `re.ASCII`; `re.match` anchors only at the start (`fullmatch` both ends); replacement refs are `\1`. Build big strings with `"".join(parts)`.

## 6. Lists, dicts, sets
- `dict` keeps insertion order; `set` order is arbitrary (str hashes are randomised per process): output `sorted(s)`. Keys must be hashable: lists/dicts cannot be keys (Go struct key → tuple or frozen dataclass).
- Names are references: `b = a` aliases; `a[:]`, `list(a)`, `a.copy()` copy shallowly; `copy.deepcopy` deeply; `[[0] * 3] * 3` shares one row; `class A: items = []` is shared by all instances (create in `__init__`).
- `sorted(xs, key=f, reverse=True)` is stable (also with `reverse`); `list.sort()` returns `None`; mixed types raise `TypeError`; Go comparator → `functools.cmp_to_key`. Negative indexes work; out of range raises `IndexError`; slices clamp silently. `d.get(k, default)`, `d.setdefault`, `collections.defaultdict`, `Counter`, `deque`. Changing a dict while iterating raises `RuntimeError`. `map` / `filter` / `zip` return one-shot iterators: wrap in `list(...)` to reuse.

## 7. Testing conventions (pytest)
- Files `tests/test_*.py`, functions `test_*`, plain `assert a == b` (rewritten to show diffs). `@pytest.mark.parametrize("a, b, want", [(7, 2, 3), (-7, 2, -4)])` replaces table tests / subtests. `with pytest.raises(ParseError, match=r"at 3"):` replaces error checks. Fixtures: `@pytest.fixture`, built-ins `tmp_path`, `monkeypatch`, `capsys`. Floats: `pytest.approx`. Data files: `Path(__file__).parent / "data" / "cases.json"`. Run one test `-k name`, stop at first failure `-x`, `-q -rA` prints a summary line per test.

```python
import pytest


def floor_div_trunc(a: int, b: int) -> int:
    """Go/Rust-style integer division (truncates toward zero)."""
    q = abs(a) // abs(b)
    return q if (a < 0) == (b < 0) else -q


@pytest.mark.parametrize("a, b, want", [(7, 2, 3), (-7, 2, -3), (7, -2, -3), (-7, -2, 3)])
def test_trunc_div(a: int, b: int, want: int) -> None:
    assert floor_div_trunc(a, b) == want


def test_parse_error_category() -> None:
    with pytest.raises(ParseError, match=r"at 3") as info:
        raise ParseError("bad token", 3)
    assert info.value.category == "parse"
```

## 8. Porting to Python: common traps (from Go, Rust, TypeScript)
1. **Division.** Go/Rust `a / b` on ints truncates → use `floor_div_trunc` above, not `int(a / b)` (float precision loss above 2^53) and not `//` (floors for negatives). Python `/` always returns `float`.
2. **Truthiness.** `if x:` is false for `0 0.0 "" [] {} () None False`. Go `x != nil` → `x is not None`; `len(s) > 0` → `if s:` only when `None` cannot occur. TS `[]` is truthy, Python `[]` is not.
3. **Identity vs equality.** `is` only for `None` (and `True` / `False` singletons). `x is 1` and `s is "a"` work by accident.
4. **Missing keys.** Go `m[k]` returns the zero value, TS `obj.k` returns `undefined`, Python raises `KeyError`: use `.get(k, default)` or `defaultdict` where the source relies on zero values.
5. **Value vs reference.** Go struct / array assignment copies; Rust moves or `.clone()`s; Python shares. Copy explicitly (`dataclasses.replace`, `copy.deepcopy`) before mutating something the caller still owns. A function that mutates its list argument changes the caller's list.
6. **Mutable default arguments** (`def f(x=[])`) are shared across calls: default to `None` and create inside. **Late-bound closures**: `[lambda: i for i in range(3)]` all return 2: bind with `lambda i=i: i`.
7. **Integers.** No overflow (§4). `bool` is an `int` (check `bool` before `int`). Go `uint` underflow does not wrap.
8. **Strings.** Go `len(s)` counts bytes, TS `length` counts UTF-16 units, Python counts code points (§5). Do not index `str` with byte offsets.
9. **Errors.** Replace `(T, error)` / `Result` with exceptions (§2); do not return error tuples or catch `Exception` broadly.
10. **Recursion limit** is 1000 frames (`RecursionError`): deep Go/Rust recursion needs iteration or `sys.setrecursionlimit` plus a thread with a big stack (`threading.stack_size`).
11. **Speed.** Python loops are 50–100× slower than Go/Rust: push work into C-level builtins (`str` methods, `re`, `sorted`, `join`, comprehensions) instead of per-character loops. Cache with `functools.cache`.

## 9. Program skeleton: JSON on stdin, JSON on stdout

```python
import json
import sys
import time


def call(op: str, args: list) -> object:  # replace: call into the library
    raise NotImplementedError(op)


def run_all(vectors: list[dict]) -> list[dict]:
    results = []
    for v in vectors:
        try:
            results.append({"id": v["id"], "ok": True, "value": call(v["op"], v["args"])})
        except LibError as e:
            results.append({"id": v["id"], "ok": False, "errorCategory": e.category, "errorMessage": str(e)})
        except Exception as e:  # the oracle must never crash
            results.append({"id": v["id"], "ok": False, "errorCategory": "internal", "errorMessage": str(e)})
    return results


def main() -> None:
    req = json.load(sys.stdin)
    iterations = max(int(req.get("iterations", 1)), 1)
    results = run_all(req["vectors"])  # results come from the first run
    start = time.perf_counter()  # monotonic
    for _ in range(iterations):
        run_all(req["vectors"])
    elapsed_ms = (time.perf_counter() - start) * 1000
    out = {"results": results, "iterations": iterations, "elapsedMs": elapsed_ms}
    sys.stdout.write(json.dumps(out, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
```
