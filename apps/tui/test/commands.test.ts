import { expect, test } from "bun:test";
import { closestCommand, commandNames, COMMANDS, helpLines, parseCommand, tokenize, type Command } from "../src/commands";

const ok = (line: string): Command => {
  const r = parseCommand(line);
  if (!r.ok) throw new Error("expected a command for " + JSON.stringify(line) + " but got: " + r.error);
  return r.command;
};
const bad = (line: string): string => {
  const r = parseCommand(line);
  if (r.ok) throw new Error("expected an error for " + JSON.stringify(line) + " but got " + JSON.stringify(r.command));
  return r.error;
};

test("an empty line is nothing; text without a slash is a question for Savant", () => {
  expect(ok("")).toEqual({ kind: "empty" });
  expect(ok("   ")).toEqual({ kind: "empty" });
  expect(ok("  why did compliance fail?  ")).toEqual({ kind: "chat", text: "why did compliance fail?" });
});

test("/migrate takes a repo, --to, and the optional --framework, --worker and --review", () => {
  expect(ok("/migrate ./repo --to go")).toEqual({ kind: "migrate", input: "./repo", to: "go", review: false });
  expect(ok("/migrate https://github.com/jmespath/jmespath.py --to go --framework gin --worker claude:claude-opus-5-5 --review")).toEqual({
    kind: "migrate",
    input: "https://github.com/jmespath/jmespath.py",
    to: "go",
    framework: "gin",
    worker: "claude:claude-opus-5-5",
    review: true,
  });
  expect(ok("/migrate --to=rust ./r --worker=savant-low")).toEqual({ kind: "migrate", input: "./r", to: "rust", worker: "savant-low", review: false });
  expect(ok('/migrate "my repo/with space" --to go')).toMatchObject({ input: "my repo/with space" });
  expect(ok("/migrate my\\ repo --to go")).toMatchObject({ input: "my repo" });
  expect(ok("/migrate --to go -- --odd-folder-name")).toMatchObject({ input: "--odd-folder-name" });
});

test("/migrate errors say what is missing", () => {
  expect(bad("/migrate")).toBe("/migrate needs a repo: /migrate <repo> --to <lang> [--framework f] [--worker kind[:model]] [--review] (a local folder or https://github.com/<owner>/<repo>)");
  expect(bad("/migrate ./repo")).toBe("/migrate needs a target language: add --to <lang> (go, rust, typescript, python, …)");
  expect(bad("/migrate ./repo --to")).toBe("/migrate: --to needs a value: --to <lang>");
  expect(bad("/migrate a b --to go")).toContain('/migrate takes one repo but got 2 ("a", "b"); put paths with spaces in quotes');
  expect(bad("/migrate ./r --to go --bogus")).toBe("/migrate: unknown option --bogus (options: --to <lang>, --framework <f>, --worker <kind[:model]>, --review)");
  expect(bad("/migrate ./r --to go --review=yes")).toBe("/migrate: --review does not take a value");
  expect(bad('/migrate "oops --to go')).toBe('unclosed double quote: add the closing "');
  expect(bad("/migrate 'oops --to go")).toBe("unclosed single quote: add the closing '");
});

test("stage commands: /lift /red /lower /verify with their options", () => {
  const stage = (over: Partial<Extract<Command, { kind: "stage" }>>): Command => ({ kind: "stage", stage: "lift", force: false, review: false, looseErrors: false, regenerateOracles: false, ...over });
  expect(ok("/lift")).toEqual(stage({ stage: "lift" }));
  expect(ok("/lift --review --force")).toEqual(stage({ stage: "lift", review: true, force: true }));
  expect(ok("/red --force")).toEqual(stage({ stage: "red", force: true }));
  expect(ok("/lower")).toEqual(stage({ stage: "lower" }));
  expect(ok("/lower --concurrency 2")).toEqual(stage({ stage: "lower", concurrency: 2 }));
  expect(ok("/lower --concurrency=3")).toEqual(stage({ stage: "lower", concurrency: 3 }));
  expect(ok("/verify --loose-errors --regenerate-oracles")).toEqual(stage({ stage: "verify", looseErrors: true, regenerateOracles: true }));
  expect(bad("/lower --concurrency 0")).toBe('/lower: --concurrency must be a whole number of at least 1 (got "0")');
  expect(bad("/lower --concurrency 1.5")).toContain("whole number");
  expect(bad("/lower --concurrency x")).toContain("whole number");
  expect(bad("/lower --concurrency")).toBe("/lower: --concurrency needs a value: --concurrency <n>");
  expect(bad("/verify --force")).toBe("/verify: unknown option --force (options: --loose-errors, --regenerate-oracles)");
  expect(bad("/lift somerun")).toContain('/lift takes no arguments (got "somerun")');
});

test("/resume, /cancel, /status, /runs, /quit take no arguments (and /resume takes --review)", () => {
  expect(ok("/resume")).toEqual({ kind: "resume", review: false });
  expect(ok("/resume --review")).toEqual({ kind: "resume", review: true });
  for (const k of ["cancel", "status", "runs", "quit"] as const) {
    expect(ok("/" + k)).toEqual({ kind: k });
    expect(bad("/" + k + " now")).toContain("/" + k + ' takes no arguments (got "now")');
  }
  expect(bad("/cancel --force")).toBe("/cancel: unknown option --force (it takes no options)");
});

test("/open, /export, /diff, /file, /help and /replay", () => {
  expect(ok("/open jmespath-py-go-20261219-101436")).toEqual({ kind: "open", runId: "jmespath-py-go-20261219-101436" });
  expect(bad("/open")).toBe("/open needs a run id: /open <runId> (/runs lists them)");
  expect(bad("/open a b")).toContain("/open needs a run id");
  expect(ok("/export ./out dir".replace(" dir", ""))).toEqual({ kind: "export", dir: "./out" });
  expect(ok('/export "my out"')).toEqual({ kind: "export", dir: "my out" });
  expect(bad("/export")).toBe("/export needs a folder: /export <dir>");
  expect(ok("/diff")).toEqual({ kind: "diff" });
  expect(ok("/diff parser")).toEqual({ kind: "diff", arg: "parser" });
  expect(ok("/file src/x.go")).toEqual({ kind: "file", arg: "src/x.go" });
  expect(bad("/diff a b")).toBe("/diff takes one argument: /diff <module>");
  expect(ok("/help")).toEqual({ kind: "help" });
  expect(ok("/help migrate")).toEqual({ kind: "help", topic: "migrate" });
  expect(ok("/replay")).toEqual({ kind: "replay" });
  expect(ok("/replay 5")).toEqual({ kind: "replay", speed: 5 });
  expect(ok("/replay 20x")).toEqual({ kind: "replay", speed: 20 });
  expect(ok("/replay instant")).toEqual({ kind: "replay", speed: "instant" });
  expect(bad("/replay 7")).toBe('/replay: speed must be 1, 5, 20 or instant (got "7")');
  expect(bad("/replay 1 2")).toContain("at most one speed");
});

test("short names: /exit /q for quit, /h /? for help; command names are not case sensitive", () => {
  expect(ok("/exit")).toEqual({ kind: "quit" });
  expect(ok("/q")).toEqual({ kind: "quit" });
  expect(ok("/h")).toEqual({ kind: "help" });
  expect(ok("/?")).toEqual({ kind: "help" });
  expect(ok("/STATUS")).toEqual({ kind: "status" });
});

test("an unknown command suggests the closest one", () => {
  expect(bad("/migrte x --to go")).toBe("unknown command /migrte. did you mean /migrate? Type /help for the list.");
  expect(bad("/lowr")).toContain("did you mean /lower?");
  expect(bad("/verfy")).toContain("did you mean /verify?");
  expect(bad("/stat")).toContain("did you mean /status?"); // a prefix of exactly one command
  expect(bad("/resum")).toContain("did you mean /resume?");
  expect(bad("/exprot")).toContain("did you mean /export?");
  expect(bad("/zzzzzz")).toBe("unknown command /zzzzzz. Type /help for the list.");
  expect(bad("/")).toBe("type a command after the slash, e.g. /help");
  expect(closestCommand("li")).toBe("lift"); // the start of exactly one command
  expect(closestCommand("re")).toBeUndefined(); // /red or /resume: no guess
  expect(closestCommand("")).toBeUndefined();
  expect(closestCommand("rd")).toBe("red");
});

test("tokenize splits like a shell: spaces, quotes, backslashes", () => {
  expect(tokenize("a b  c")).toEqual({ tokens: ["a", "b", "c"] });
  expect(tokenize('a "b c" d')).toEqual({ tokens: ["a", "b c", "d"] });
  expect(tokenize("a 'b \"c\"' d")).toEqual({ tokens: ["a", 'b "c"', "d"] });
  expect(tokenize('a "" b')).toEqual({ tokens: ["a", "", "b"] });
  expect(tokenize("a\\ b")).toEqual({ tokens: ["a b"] });
  expect(tokenize('say "hi \\"there\\""')).toEqual({ tokens: ["say", 'hi "there"'] });
  expect(tokenize("")).toEqual({ tokens: [] });
});

test("help lists every command with its usage; /help <command> shows one", () => {
  const all = helpLines().join("\n");
  for (const c of COMMANDS) expect(all).toContain(c.usage);
  expect(commandNames()).toEqual(["migrate", "open", "runs", "resume", "lift", "red", "lower", "verify", "cancel", "status", "replay", "export", "diff", "file", "help", "quit"]);
  expect(helpLines("lower")).toEqual(["/lower [--concurrency n]", "  stage 3: workers implement every module until the tests pass"]);
  expect(helpLines("/lower")).toEqual(helpLines("lower"));
  expect(helpLines("lowr")[0]).toBe("no command /lowr. did you mean /lower?");
});
