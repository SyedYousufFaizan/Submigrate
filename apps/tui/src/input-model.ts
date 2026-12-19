// What the input bar holds: the text being typed and the command history (in memory, the last 100 lines). Plain TS.
// Works with React's useSyncExternalStore: subscribe(fn) and getSnapshot() are bound arrow functions.
export const HISTORY_MAX = 100;

export class InputModel {
  private text = "";
  private readonly lines: string[] = [];
  /** How far back in the history the user is (1 = the newest line); 0 = typing a new line. */
  private back = 0;
  /** What was being typed before the user went up into the history. */
  private draft = "";
  private readonly listeners = new Set<() => void>();

  getSnapshot = (): string => this.text;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  get history(): readonly string[] {
    return this.lines;
  }

  private set(text: string): void {
    if (text === this.text) return;
    this.text = text;
    for (const fn of [...this.listeners]) fn();
  }

  /** The user typed: this is now the line being written (it also ends any walk through the history). */
  setValue(text: string): void {
    if (text !== this.text) this.back = 0;
    this.set(text);
  }

  /** Puts text in the input without touching the history position (e.g. "/" typed while the feed had focus). */
  insert(text: string): void {
    this.back = 0;
    this.set(text);
  }

  /** Enter: remembers the line (not empty ones, not the same line twice in a row) and clears the input. Returns the line. */
  submit(value: string = this.text): string {
    const line = value.trim();
    if (line !== "" && this.lines[this.lines.length - 1] !== line) {
      this.lines.push(line);
      if (this.lines.length > HISTORY_MAX) this.lines.splice(0, this.lines.length - HISTORY_MAX);
    }
    this.back = 0;
    this.draft = "";
    this.set("");
    return line;
  }

  /** ↑: an older line. */
  up(): void {
    if (this.lines.length === 0 || this.back >= this.lines.length) return;
    if (this.back === 0) this.draft = this.text;
    this.back++;
    this.set(this.lines[this.lines.length - this.back]!);
  }

  /** ↓: a newer line, and at the end what was being typed before. */
  down(): void {
    if (this.back === 0) return;
    this.back--;
    this.set(this.back === 0 ? this.draft : this.lines[this.lines.length - this.back]!);
  }
}
