// Mask anything that looks like an API key (SPEC §18).
const R = "[redacted]";

const PATTERNS: RegExp[] = [
  // Anthropic / OpenAI / SubQ style keys: sk-..., sk-ant-..., sk-proj-...
  /\bsk-[A-Za-z0-9_\-]{8,}/g,
  // Google API keys
  /\bAIza[0-9A-Za-z_\-]{20,}/g,
  // GitHub tokens
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g,
];

// "Bearer <tok>", "key: <tok>", "api_key=<tok>", "token \"<tok>\"", "x-api-key: <tok>"
const LABELLED = /\b(Bearer|[A-Za-z0-9_\-]*(?:key|token|secret|password))(["']?\s*[:=]?\s*["']?|\s+)([A-Za-z0-9+/=_\-.]{32,})/gi;
// Slugs like "submigrate-jmespath-py-go-a1b2c3d4e5f6" (cache keys, run ids) are not secrets.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){2,}$/;
// Bare long tokens (≥ 40 chars, ≥ 4 digits and ≥ 4 letters): unlabelled base64/hex secrets.
const LONG_TOKEN = /\b[A-Za-z0-9_+]{40,}={0,2}/g;

export function redact(text: string): string {
  let s = text;
  for (const p of PATTERNS) s = s.replace(p, R);
  s = s.replace(LABELLED, (m: string, label: string, sep: string, tok: string) => (SLUG.test(tok) ? m : label + sep + R));
  s = s.replace(LONG_TOKEN, (m) => {
    if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(m)) return m; // git SHAs and sha256 digests
    const digits = m.replace(/[^0-9]/g, "").length;
    const letters = m.replace(/[^A-Za-z]/g, "").length;
    return digits >= 4 && letters >= 4 ? R : m;
  });
  return s;
}

/** A safe one-line message for any thrown value, with keys masked. */
export function redactError(e: unknown): string {
  let msg: string;
  if (e instanceof Error) msg = e.name && e.name !== "Error" ? e.name + ": " + e.message : e.message;
  else if (typeof e === "string") msg = e;
  else {
    try {
      msg = JSON.stringify(e) ?? String(e);
    } catch {
      msg = String(e);
    }
  }
  return redact(msg);
}
