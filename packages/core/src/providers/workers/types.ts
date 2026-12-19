// Worker provider interface (SPEC §10). Provider-neutral surface; conversations stay provider-native.

export interface ToolDef {
  name: string;
  description: string;
  /** JSON schema of the input (type "object", additionalProperties false, every property required). */
  inputSchema: Record<string, unknown>;
  /** Validates a parsed tool input before it runs (e.g. a zod safeParse). */
  parse: (input: unknown) => { ok: true; value: unknown } | { ok: false; error: string };
}

export type ToolHandler = (name: string, input: unknown) => Promise<{ content: string; isError?: boolean }>;

/** Provider-native, JSON-serializable conversation. send() appends to messages. */
export interface WorkerConversation {
  provider: string;
  system: string;
  tools: ToolDef[];
  messages: unknown[];
}

export interface WorkerSendOptions {
  maxTurns: number;
  onTool: ToolHandler;
  onText?: (t: string) => void;
  /** Called with every provider-native message appended to conv.messages (user, assistant, tool results) — for transcripts. */
  onMessage?: (message: unknown) => void;
  /** Cancels the turn: an in-flight model request is aborted and RunCancelledError is thrown; no new request or tool call starts. */
  signal?: AbortSignal;
}

export interface WorkerSendResult {
  finalText: string;
  usage: { input: number; output: number };
  /** Model requests made in this send() call. */
  turns: number;
  /** Last stop/finish reason, or "max_turns" when the loop hit maxTurns. */
  stopReason: string;
  costUsd: number | null;
}

export interface WorkerClient {
  /** e.g. "claude:claude-opus-5-5" */
  label: string;
  model: string;
  startConversation(system: string, tools: ToolDef[]): WorkerConversation;
  /** Appends userText, runs the tool loop, appends every turn to conv.messages so a fix turn can continue it. */
  send(conv: WorkerConversation, userText: string, opts: WorkerSendOptions): Promise<WorkerSendResult>;
}

/** Runs a validated tool call; turns thrown errors into is-error results. */
export async function runTool(
  tools: ToolDef[],
  name: string,
  input: unknown,
  onTool: ToolHandler,
): Promise<{ content: string; isError: boolean }> {
  const def = tools.find((t) => t.name === name);
  if (!def) return { content: "unknown tool: " + name, isError: true };
  const parsed = def.parse(input);
  if (!parsed.ok) {
    return { content: "INVALID_INPUT: " + parsed.error + " — re-issue the call with input matching the schema", isError: true };
  }
  try {
    const r = await onTool(name, parsed.value);
    return { content: r.content, isError: r.isError === true };
  } catch (err) {
    return { content: "tool failed: " + (err instanceof Error ? err.message : String(err)), isError: true };
  }
}
