# Rust reference sheet (edition 2021)

Workspace rules: edition 2021, stable toolchain, only `serde` and `serde_json` as dependencies unless the task allows more (`thiserror`, `anyhow`, `regex`, `indexmap` are NOT available by default: hand-write what you need). Warnings are fine, errors are not. `cargo test --no-run --quiet` compiles library, binaries and all tests.

## 1. Package layout and naming

- `Cargo.toml`: `[package] name = "jmespath"`, `edition = "2021"`; `[dependencies] serde = { version = "1", features = ["derive"] }`, `serde_json = "1"`. Crate name in code = package name with `-` → `_`.
- `src/lib.rs` declares one module per Python module: `pub mod lexer;` → `src/lexer.rs`. A module with children: `src/parser.rs` + `src/parser/ast.rs` (or `src/parser/mod.rs`). Re-export the public API in `lib.rs`: `pub use error::{Error, Result};`. Binaries: `src/bin/<name>.rs` (call the library as `use jmespath::search;`). Integration tests: `tests/<module>_test.rs` (each file is its own crate, public API only). Fixtures: `testdata/` or `tests/data/`.
- Modules inside one crate may reference each other circularly (`use crate::parser::Node;`), so Python import cycles need no restructuring. Items are private by default (struct fields too): `pub` for the locked target API, `pub(crate)` for crate-internal sharing.
- Naming: `snake_case` for functions, variables, modules, files; `UpperCamelCase` for types, traits, enum variants; `SCREAMING_SNAKE` for `const` / `static`. Python names that are Rust keywords (`type`, `match`, `ref`, `in`, `move`, `use`, `mod`, `loop`, `fn`) → rename (`ty`, `kind`) or raw identifier `r#type`.
- No classes or inheritance. `struct` + `impl` block for methods (`pub fn new(..) -> Self`), `trait` for shared behaviour, `enum` for variants, composition instead of base classes. No overloading, default arguments or keyword arguments: use distinct names, `Option<T>` parameters, a config struct with `..Default::default()`, or a builder.
- Dunder methods: `__eq__` → `PartialEq`, `__repr__` → `Debug`, `__str__` → `Display`, `__hash__` → `Hash`, `__lt__` → `PartialOrd`/`Ord`, `__iter__` → `Iterator`/`IntoIterator`, `__len__` → `len()`, `__getitem__` → `get()` / `Index`. `#[derive(Debug, Clone, PartialEq)]` on every data type.

## 2. Error handling

- Fallible functions return `Result<T, E>`; absence returns `Option<T>`. The `?` operator returns early on `Err`/`None` and converts the error with `From`: `fn f() -> Result<T, MyError>` using `?` on a `ParseIntError` needs `impl From<ParseIntError> for MyError`. `opt.ok_or(Error::X)?` turns `None` into an error; `res.map_err(|e| Error::Y(e.to_string()))?` remaps.
- Python exception hierarchy → ONE enum whose variants are the subclasses, plus `impl Display` and `impl std::error::Error` (shown below; `thiserror` generates the same). `raise X` → `return Err(X)`; `except X as e` → `match` / `if let Err(Error::Parse { .. }) = r` / `matches!`; `raise ... from e` → keep the cause in a field (`String` or `Box<dyn std::error::Error>`) and override `source()`; `finally` → run the cleanup after the `match` or hold a guard whose `Drop` cleans up.
- `unwrap()`, `expect()`, `v[i]`, slicing and integer division by zero PANIC. Use them only in tests or for states that are truly impossible; any path reachable from input must return `Err`. Convert a panic at a boundary with `std::panic::catch_unwind(AssertUnwindSafe(|| ...))`.
- `Result<(), Box<dyn std::error::Error>>` is fine for `main` and tests, not for library APIs. If tests compare message text, keep the Python message verbatim. `E` must be `Debug` for `unwrap` and `assert_eq!` on a `Result`.

```rust
use std::fmt;

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    Parse { pos: usize, message: String },
    Type(String),
    Value(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// The errorCategory string used by oracles and tests.
    pub fn category(&self) -> &'static str {
        match self {
            Error::Parse { .. } => "parse",
            Error::Type(_) => "type",
            Error::Value(_) => "value",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Parse { pos, message } => write!(f, "parse error at {pos}: {message}"),
            Error::Type(m) => write!(f, "type error: {m}"),
            Error::Value(m) => write!(f, "value error: {m}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::num::ParseIntError> for Error {
    fn from(e: std::num::ParseIntError) -> Self {
        Error::Value(e.to_string())
    }
}

pub fn parse_index(s: &str) -> Result<i64> {
    Ok(s.trim().parse::<i64>()?) // ParseIntError -> Error via From
}
```

## 3. Data modelling for dynamic data

- "Any Python/JSON value" = `serde_json::Value`: `Null`, `Bool(bool)`, `Number(Number)`, `String(String)`, `Array(Vec<Value>)`, `Object(Map<String, Value>)`. Read: `as_str() as_i64() as_u64() as_f64() as_bool() as_array() as_object() is_null()` (all `Option`/`bool`), `v.get("k")` / `v.get(0)` (`Option<&Value>`), `v["k"]` (yields `Null` when missing, never panics on `Value`). Build: `json!({"a": [1, 2.5, null]})`, `Value::from(x)`. `isinstance` → `match` on the variant.
- Class hierarchies and dict nodes with a `"type"` key → an `enum` with data; recursion needs `Box` or `Vec`. `match` must be exhaustive: handle every variant, use `_ =>` deliberately. Closed set of kinds → enum, open set → `Box<dyn Trait>`.
- `None` → `Option<T>` (distinguishes absent from `0` / `""` / `false`). Tuples → tuples or small structs; sets → `HashSet` / `BTreeSet`; dicts → `HashMap` / `BTreeMap`. `f64` prevents `Eq`, `Hash`, `Ord` derives.
- Ownership defaults while porting: parameters borrow (`&str`, `&[T]`, `&Value`), return values are owned, structs own their data (`String`, `Vec`; no lifetime parameters unless unavoidable). If the borrow checker fights you, `.clone()` first and optimise later. Parent pointers and graphs: store indices into a `Vec` arena (`type NodeId = usize`) or use `Rc<RefCell<T>>`.

```rust
use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Field(String),
    Index(i64),
    Subexpression(Box<Node>, Box<Node>),
    Literal(Value),
    Function { name: String, args: Vec<Node> },
}

/// JMESPath's rule (null, false, "", [], {} are false; numbers never are).
/// Port the SOURCE's exact rule: Python's also treats 0 and 0.0 as false.
pub fn is_false(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Bool(b) => !*b,
        Value::String(s) => s.is_empty(),
        Value::Array(a) => a.is_empty(),
        Value::Object(o) => o.is_empty(),
        Value::Number(_) => false,
    }
}

/// Equality like Python/JSON: 1 == 1.0, true != 1, deep.
pub fn json_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| json_equal(p, q))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, p)| y.get(k).is_some_and(|q| json_equal(p, q)))
        }
        _ => a == b,
    }
}
```

## 4. JSON and number pitfalls

- `serde_json::from_str::<Value>(&s)?`, `from_reader`, `to_string(&v)?` (compact: `{"a":1,"b":[1,2]}`; Python's default adds a space after `,` and `:`, `separators=(",", ":")` matches), `to_string_pretty` (2 spaces). Non-ASCII is written raw (Python's default `ensure_ascii=True` writes `\u00e9`). Duplicate keys: last wins (as Python). Nesting deeper than 128 is a parse error (Python allows ~1000).
- `Number` remembers how the literal was written: `1` → integer (`u64`/`i64`), `1.0` and `1e2` → `f64` (`100.0`). So `json!(1) != json!(1.0)` and `Value` equality is NOT Python's `1 == 1.0`: compare via `as_f64()` (lossy above 2^53) or by cases. `as_i64()` of `1.0` is `None`; `as_f64()` of an int is `Some`. Integers beyond `u64` silently become `f64`. Keep ints as ints and floats as floats like the source; never "prettify". `Number::from_f64(f)` is `None` for NaN/±inf (JSON has neither; Python prints `NaN`).
- Key order: `Map` is a `BTreeMap`, so objects serialise SORTED by key; Python keeps insertion order. If order is observable (`keys()`, dumps), keep a separate `Vec<String>`, or the `preserve_order` feature when dependencies may change.
- Float text differs from Python (observed with serde_json 1.0.157): serde_json writes `1.0`, `1e+16`, `1.5e-7`; Python writes `1.0`, `1e+16`, `1.5e-07`. Compare parsed values, never JSON text. Plain `format!("{}", f)` never uses an exponent (`1e16` prints `10000000000000000`), `{:?}` does (`1e16`) and always shows `.0` on integral floats. Build JSON text with serde_json, not `format!`.
- `as` casts never fail: `300.7 as u8` = 255 (saturates), `f64::NAN as i32` = 0, `-1i32 as u32` wraps, `i64 as f64` rounds above 2^53. Use `u8::try_from(x)` / `i64::try_from(u)` when the source would raise. Integer overflow PANICS in debug (`cargo test`) and WRAPS in release (`cargo run --release`, the oracle!): use `checked_add`, `wrapping_mul`, `saturating_sub`, or `i128`. `i64::MIN / -1` and any integer `/ 0`, `% 0` panic; floats give `inf`/NaN.
- `f64`: `NaN != NaN`; no `Ord` (use `partial_cmp` / `total_cmp`); `round()` rounds half away from zero (Python `round` is banker's: `round_ties_even()`, Rust 1.77+); `floor()` returns `f64` (Python: `int`).
- Derive: `#[derive(Serialize, Deserialize)]` with `#[serde(rename = "type")]`, `#[serde(default)]`, `#[serde(skip_serializing_if = "Option::is_none")]`, `#[serde(tag = "type")]` (internally tagged enum). Prefer `Value` for open-ended data.

## 5. Strings and Unicode

- `String` owned, `&str` borrowed, both UTF-8. `s.len()` is BYTES (`"é😀".len()` = 6). Python `len(s)` = `s.chars().count()` (code points, not grapheme clusters; same as Python). `s[i]` does not compile. `&s[a..b]` slices BYTE offsets and panics off a char boundary: use `s.get(a..b)` (`Option`), `s.char_indices()`, or `let cs: Vec<char> = s.chars().collect();` for random access (`chars().nth(i)` is O(n)).
- `char` is a Unicode scalar value: lone surrogates cannot exist; serde_json joins a valid `\ud83d\ude00` pair and errors on a lone one (Python keeps it). JS-style length: `s.encode_utf16().count()`. `char::from_u32(n)` → `Option`; `c as u32`; `c.len_utf8()`. Literal escapes: `'\u{1F600}'`, `b'a'` is a `u8`.
- Bytes: `s.as_bytes()`, `s.bytes()`, `String::from_utf8(vec)?` (errors on invalid UTF-8), `String::from_utf8_lossy(&b)` (U+FFFD). `<` on strings is bytewise = code-point order, like Python. `a + &b` moves `a`: prefer `push_str`, `format!`, `String::with_capacity`.
- Python → Rust: `split()` → `split_whitespace()`; `split(sep)` → `split(sep)` (`"".split(",")` gives `[""]` too); `strip()` → `trim()`; `removeprefix` → `strip_prefix(p)` (`Option`); `lstrip("ab")` → `trim_start_matches(['a', 'b'])`; `in` → `contains`; `find` → `find` (byte offset, `Option`); `sep.join(xs)` → `xs.join(sep)`; `lower()` → `to_lowercase()`; `int(s)` → `s.parse::<i64>()` (error on spaces and `_`); `isdigit` → `c.is_ascii_digit()` (Unicode: `c.is_numeric()`); `isalpha` → `c.is_alphabetic()`; `isspace` → `c.is_whitespace()`.
- Quoting: `{:?}` gives Rust escaping (not Python `repr`); JSON string → `serde_json::to_string(&s)`. Raw string: `r#"..."#`. No regex in std: write a scanner or use `regex` only if allowed.

## 6. Collections, ownership, iterators

- `Vec<T>` has no nil/empty split; use `Option<Vec<T>>` if the source distinguishes. `v[i]` panics out of range, `v.get(i)` is `Option`, `&v[a..b]` panics, `v.get(a..b)` is `Option`. Python slicing clamps silently: clamp by hand with `min` / `max`. Indices are `usize`: `i - 1` at 0 panics (debug) or wraps (release): `checked_sub` / `saturating_sub`. Keep `i64` for Python negative-index arithmetic and convert once (`norm_index` below).
- `HashMap` order is random per process; `BTreeMap` is sorted; for insertion order use `Vec<(K, V)>` (or `indexmap` if allowed). `*m.entry(k).or_insert(0) += 1`; `m.get(k)` → `Option<&V>`; `m.get(k).cloned().unwrap_or(default)`; `m.contains_key`; `m.remove(k)`.
- Aliasing: Python names share one mutable object; Rust values are MOVED (the old name dies) or `.clone()`d (independent deep copy). Two live mutable references to the same data are a compile error: pass `&mut T`, return the new value, or use indices. Mutating a collection while iterating it is a compile error: collect the keys/indices first, or use `retain` / `drain`. `std::mem::take(&mut x)` / `replace` move a value out of a `&mut`.
- Sorting: `sort`, `sort_by`, `sort_by_key` are STABLE (as Python); `sort_unstable*` are not. Floats: `v.sort_by(|a, b| a.total_cmp(b))`. `reverse=True` → `sort_by(|a, b| b.key.cmp(&a.key))` (keeps stability), not sort-then-reverse.
- Iterators are lazy: `.iter().map(..).filter(..).collect::<Vec<_>>()`; `.iter()` borrows, `.into_iter()` consumes. `enumerate zip rev any all sum max_by min_by_key windows(n) chunks(n)`. `.collect::<Result<Vec<_>, _>>()?` stops at the first `Err`. `let Some(x) = opt else { return Err(..) };` (let-else) and `matches!(v, Value::Null)` are idiomatic.

```rust
/// Python-style index: negative counts from the end; None when out of range.
pub fn norm_index(i: i64, len: usize) -> Option<usize> {
    let j = if i < 0 { i + len as i64 } else { i };
    if j >= 0 && (j as usize) < len { Some(j as usize) } else { None }
}

/// s[start:end] by code points, clamped like Python for non-negative bounds.
pub fn slice_chars(s: &str, start: usize, end: usize) -> String {
    s.chars().skip(start).take(end.saturating_sub(start)).collect()
}

/// Python a // b (b != 0, not (i64::MIN, -1)).
pub fn floor_div(a: i64, b: i64) -> i64 {
    let q = a / b;
    if a % b != 0 && ((a < 0) != (b < 0)) { q - 1 } else { q }
}

/// Python a % b (b != 0).
pub fn floor_mod(a: i64, b: i64) -> i64 {
    let r = a % b;
    if r != 0 && ((r < 0) != (b < 0)) { r + b } else { r }
}
```

## 7. Testing conventions

- Unit tests sit at the bottom of the file they test and see private items through `use super::*;`. Integration tests in `tests/<name>.rs` use only the public API (`use jmespath::...;`); shared helpers in `tests/common/mod.rs` (`mod common;`). `assert_eq!(left, right)`, `assert_ne!`, `assert!(cond, "msg {x}")` need `Debug + PartialEq`. Float compare: `(a - b).abs() < 1e-9`. Error kind: `assert!(matches!(r, Err(Error::Parse { .. })))`. `#[should_panic(expected = "text")]` for panics. A test may return `Result<(), Box<dyn std::error::Error>>` and use `?`.
- No subtests: table-driven = loop over an array of tuples with the case in the assertion message. Fixtures: `include_str!("../testdata/cases.json")` (path relative to the SOURCE FILE) or `std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/testdata/cases.json"))` (relative to the crate root). Tests run in parallel threads: a panic fails only that test; do not share mutable global state. Test threads have a 2 MB stack: deep recursion needs `std::thread::Builder::new().stack_size(..)`.
- Run: `cargo test --no-fail-fast`; one test `cargo test name`; show output `-- --nocapture`; `#[ignore]` for slow ones. Code blocks in `///` doc comments are compiled and run as doc-tests: mark illustrative blocks with the language tag text or ignore, or avoid fenced blocks in doc comments.

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floor_ops_match_python() {
        // (a, b, a // b, a % b)
        let cases = [(7, 2, 3, 1), (-7, 2, -4, 1), (7, -2, -4, -1), (-7, 3, -3, 2)];
        for (a, b, q, r) in cases {
            assert_eq!(floor_div(a, b), q, "floor_div({a}, {b})");
            assert_eq!(floor_mod(a, b), r, "floor_mod({a}, {b})");
        }
    }

    #[test]
    fn error_category() -> std::result::Result<(), Box<dyn std::error::Error>> {
        let err = parse_index("x").unwrap_err();
        assert_eq!(err.category(), "value");
        assert_eq!(parse_index(" 42 ")?, 42);
        Ok(())
    }
}
```

## 8. Porting from Python: common traps

1. **Truthiness** does not exist: `if x` needs a `bool`. Write `x.is_empty()`, `x.is_none()`, `x == 0` per static type; for dynamic values one helper (`is_false` above).
2. **Integer division and modulo.** `/` and `%` truncate toward zero: `-7 / 2 == -3`, `-7 % 3 == -1`. Python floors: `-7 // 2 == -4`, `-7 % 3 == 2`. `rem_euclid` / `div_euclid` are NOT Python's for negative divisors: use `floor_div` / `floor_mod`. Python `/` is float: `a as f64 / b as f64`.
3. **Overflow** (§4): Python ints never overflow; Rust panics in debug and wraps in release. Use `i128` or checked ops where the source can reach big values.
4. **Types are strict.** `1 == 1.0` does not compile; `bool` is not an integer; `usize` (indices) vs `i64` (JSON ints) need `as` / `try_from`. `json!(true) != json!(1)` (as in JSON, unlike Python).
5. **None vs zero values** → `Option`. **Dict order** → §4, §6. **Mutable default args** (`def f(x=[])`) → `Option<Vec<T>>` and create the value inside; do not copy the shared-state bug.
6. **Exceptions → `Result`** (§2): every caller must write `?` or `match`. Generators that raise mid-way → return `Result<Vec<T>, E>` or `impl Iterator<Item = Result<T, E>>`.
7. **Dynamic access** (`getattr`, `isinstance`, duck typing, `obj[key]`) → `match` on an enum, a trait, or `HashMap<&str, fn(&Value) -> Result<Value>>`. The Python pattern `getattr(self, "visit_" + node["type"])(node)` → `match node { Node::Field(..) => self.visit_field(..), .. }`.
8. **Borrow checker.** `for x in &self.items { self.mutate(x) }` fails (shared + mutable borrow of `self`): iterate by index, collect first, clone the item, or split the struct. A method returning a reference keeps `self` borrowed for as long as the reference lives: return an owned value. Closures that outlive the function need `move`.
9. **Recursion**: recursive types need `Box`; deep recursion overflows the stack (main 8 MB, tests 2 MB, SIGSEGV-style abort, not an exception). Python's `RecursionError` (~1000) has no equivalent: count depth explicitly if tests expect an error.
10. **Everything is immutable by default** (`let mut` to mutate). Shadowing is idiomatic (`let s = s.trim();`). `with` → RAII / `Drop`; `lambda` → `|x| x + 1`; decorators → wrapper functions; `yield` → return a `Vec` or `impl Iterator`.
11. **Output.** `println!` panics on a closed pipe; log with `eprintln!`; write the final result with one `println!`. `{}` needs `Display`, `{:?}` needs `Debug`; `f"{x!r}"` → `{:?}` (Rust escaping).

## 9. Program skeleton: JSON on stdin, JSON on stdout

```rust
use serde_json::{json, Value};
use std::io::Read;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::Instant;

/// Replace: call into the library. Err = (errorCategory, errorMessage).
fn call(op: &str, _args: &[Value]) -> Result<Value, (String, String)> {
    Err(("internal".into(), format!("unknown op {op}")))
}

fn run_all(vectors: &[Value]) -> Vec<Value> {
    vectors
        .iter()
        .map(|v| {
            let id = v["id"].clone();
            let op = v["op"].as_str().unwrap_or("");
            let args = v["args"].as_array().cloned().unwrap_or_default();
            match catch_unwind(AssertUnwindSafe(|| call(op, &args))) {
                Ok(Ok(value)) => json!({"id": id, "ok": true, "value": value}),
                Ok(Err((cat, msg))) => json!({"id": id, "ok": false, "errorCategory": cat, "errorMessage": msg}),
                Err(_) => json!({"id": id, "ok": false, "errorCategory": "internal", "errorMessage": "panic"}),
            }
        })
        .collect()
}

fn main() {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).expect("read stdin");
    let req: Value = serde_json::from_str(&input).expect("invalid JSON on stdin");
    let iterations = req["iterations"].as_u64().unwrap_or(1).max(1);
    let vectors = req["vectors"].as_array().cloned().unwrap_or_default();
    let mut results = Vec::new();
    let start = Instant::now(); // monotonic
    for i in 0..iterations {
        let r = run_all(&vectors);
        if i == 0 {
            results = r;
        }
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    println!("{}", json!({"results": results, "iterations": iterations, "elapsedMs": elapsed_ms}));
}
```
