// Test vs source classification and source-language detection (SPEC §12.3).

const TEST_PATTERNS: readonly RegExp[] = [
  /(^|\/)(tests?|spec|specs|__tests__|testdata|test_data|fixtures)\//,
  /(^|\/)test_[^/]+\.py$/,
  /_test\.(py|go|rs)$/,
  /\.(test|spec)\.[jt]sx?$/,
  /(^|\/)[^/]*Tests?\.(java|kt|cs)$/,
  /_spec\.rb$/,
];

/** True when a repo-relative path (forward slashes) is a test file. Everything else is source. */
export function isTestPath(p: string): boolean {
  return TEST_PATTERNS.some((re) => re.test(p));
}

const EXT_LANG: Readonly<Record<string, string>> = {
  py: "python",
  go: "go",
  rs: "rust",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  java: "java",
  kt: "kotlin",
  rb: "ruby",
  cs: "csharp",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  php: "php",
  ex: "elixir",
  exs: "elixir",
  zig: "zig",
  scala: "scala",
  dart: "dart",
  lua: "lua",
  hs: "haskell",
  ml: "ocaml",
  clj: "clojure",
};

/** Most common programming language by file extension ("unknown" if none). Ties break alphabetically. */
export function detectSourceLanguage(files: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const f of files) {
    const base = f.slice(f.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    if (dot <= 0) continue;
    const lang = EXT_LANG[base.slice(dot + 1).toLowerCase()];
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  let best = "unknown";
  let bestN = 0;
  for (const [lang, n] of [...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (n > bestN) {
      best = lang;
      bestN = n;
    }
  }
  return best;
}
