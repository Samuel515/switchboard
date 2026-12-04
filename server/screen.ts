// What a live claude is doing, read from its screen. Claude Code draws with cursor
// moves, so raw output isn't text: each session feeds a headless terminal and we read that.
import xterm from "@xterm/headless";

export type ScreenState =
  /** Started, nothing usable drawn yet. */
  | "starting"
  /** A turn is in progress. */
  | "running"
  /** At the input box, waiting for a prompt. */
  | "idle"
  /** A question needs an answer in the terminal: trust, permission, first-run setup. */
  | "needs-you";

export type ScreenInfo = { state: ScreenState; mode?: string; question?: string };

export class Screen {
  term: InstanceType<typeof xterm.Terminal>;

  constructor(cols: number, rows: number) {
    this.term = new xterm.Terminal({ cols, rows, scrollback: 500, allowProposedApi: true });
  }

  write(data: string) {
    this.term.write(data);
  }

  resize(cols: number, rows: number) {
    this.term.resize(cols, rows);
  }

  /** The visible rows, trimmed. */
  lines(): string[] {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let i = b.viewportY; i < b.viewportY + this.term.rows; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
    return out;
  }

  read(): ScreenInfo {
    return classify(this.lines());
  }

  dispose() {
    this.term.dispose();
  }
}

const RULE = /^─{10,}/;

/** Pure function over screen lines, so it can be tested with captured screens. */
export function classify(all: string[]): ScreenInfo {
  // Dialogs are often drawn near the top with empty rows below: ignore the empty tail.
  let end = all.length;
  while (end > 0 && !all[end - 1]!.trim()) end--;
  const lines = all.slice(0, end);
  const text = lines.join("\n");
  const tail = lines.slice(-18).join("\n");
  const mode = text.match(/(manual|auto|plan|accept edits|bypass permissions) mode on/i)?.[1]?.toLowerCase();

  // A select prompt: options with a ❯ cursor and a confirm hint.
  // "Esc to cancel" alone also appears under the input box (e.g. "Continuing automatically at 12:20pm · Esc to cancel"),
  // so it only counts when there's no input box.
  const strong = /Enter to confirm|Press Enter to continue|Do you want to proceed\?|press ↓ to Yes/.test(tail);
  const weak = /Esc to cancel|Esc to exit/.test(tail);
  if (strong || (weak && inputBox(lines) === null)) {
    return { state: "needs-you", mode, question: question(lines) };
  }
  if (/esc to interrupt/i.test(tail)) return { state: "running", mode };

  const box = inputBox(lines);
  return box !== null ? { state: "idle", mode } : { state: "starting", mode };
}

/** The input box: two horizontal rules with a ❯ line between them. Returns its text, or null. */
export function inputBox(all: string[]): string | null {
  let end = all.length;
  while (end > 0 && !all[end - 1]!.trim()) end--;
  const lines = all.slice(0, end);
  for (let bottom = lines.length - 1; bottom > 0; bottom--) {
    if (!RULE.test(lines[bottom]!.trim())) continue;
    for (let top = bottom - 1; top >= Math.max(0, bottom - 40); top--) {
      if (!RULE.test(lines[top]!.trim())) continue;
      const inner = lines.slice(top + 1, bottom);
      if (inner.length && /^❯/.test(inner[0]!.trim())) {
        return inner
          .map((l, i) => (i === 0 ? l.trim().replace(/^❯\s?/, "") : l.trim()))
          .join("\n")
          .trim();
      }
      break;
    }
  }
  return null;
}

/** First meaningful line above the options, for "Claude is asking: …". */
function question(lines: string[]): string | undefined {
  const i = lines.findIndex((l) => /^\s*❯\s/.test(l) && !/^\s*❯\s*$/.test(l));
  const above = lines.slice(0, i < 0 ? lines.length : i);
  // The question itself when there is one ("Is this a project you created or one you trust?").
  const q = [...above].reverse().find((l) => /\?\s*(\(|$)/.test(l.trim()));
  if (q) return q.trim().replace(/^Quick safety check:\s*/, "").replace(/\?.*$/, "?").slice(0, 200);
  for (let j = (i < 0 ? lines.length : i) - 1; j >= 0; j--) {
    const l = lines[j]!.trim();
    if (l && !RULE.test(l) && !/^╌+$/.test(l)) return l.slice(0, 200);
  }
  return undefined;
}
