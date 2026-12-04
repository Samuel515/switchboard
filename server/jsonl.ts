// Parsing Claude Code session transcripts (~/.claude/projects/<project>/<session>.jsonl).
// Format notes: docs/verified-behaviour.md.
import fs from "node:fs";

export type Usage = {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
};

export type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking?: string }
  | { type: "redacted_thinking" }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "server_tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content?: string | Block[]; is_error?: boolean }
  | { type: "image"; source?: unknown }
  | { type: "document"; source?: unknown; title?: string }
  | { type: string; [k: string]: unknown };

/** A chat entry: user, assistant, system or attachment. Other entry types are internal. */
export type Entry = {
  type: string;
  uuid?: string;
  parentUuid?: string | null;
  timestamp?: string;
  sessionId?: string;
  cwd?: string;
  gitBranch?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  entrypoint?: string;
  subtype?: string;
  content?: string;
  message?: { id?: string; role?: string; model?: string; content?: string | Block[]; usage?: Usage };
  // title entries
  aiTitle?: string;
  customTitle?: string;
};

/** Lines we need. Chat lines start with {"parentUuid"; titles with their type. The rest is skipped unparsed. */
export function wanted(line: string): boolean {
  return line.startsWith('{"parentUuid"') || line.startsWith('{"type":"ai-title"') || line.startsWith('{"type":"custom-title"');
}

export function parseLine(line: string): Entry | null {
  if (!wanted(line)) return null;
  try {
    const e = JSON.parse(line) as Entry;
    return e && typeof e === "object" && typeof e.type === "string" ? e : null;
  } catch {
    return null;
  }
}

/**
 * Calls fn for each wanted complete line from byte `start`. Returns the offset after the last
 * complete line, so a half-written line is read next time. Skipped lines are never decoded.
 */
export function forEachLine(fd: number, start: number, fn: (e: Entry) => void): number {
  const chunk = Buffer.alloc(1 << 22);
  let carry: Buffer = Buffer.alloc(0);
  let pos = start;
  let offset = start;
  for (;;) {
    const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
    if (n <= 0) break;
    pos += n;
    const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, n)]) : chunk.subarray(0, n);
    let from = 0;
    for (let nl = buf.indexOf(10, from); nl >= 0; nl = buf.indexOf(10, from)) {
      // {"p… (chat) or {"t… (titles); everything else is internal and large.
      if (buf[from] === 123 && (buf[from + 2] === 112 || buf[from + 2] === 116)) {
        const e = parseLine(buf.toString("utf8", from, nl));
        if (e) fn(e);
      }
      offset += nl + 1 - from;
      from = nl + 1;
    }
    carry = Buffer.from(buf.subarray(from));
  }
  return offset;
}

export function readEntries(file: string, fn: (e: Entry) => void) {
  const fd = fs.openSync(file, "r");
  try {
    forEachLine(fd, 0, fn);
  } finally {
    fs.closeSync(fd);
  }
}

export const contextTokens = (u?: Usage) => (u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : 0);

/** Windows paths: upper-case drive letter, backslashes. Claude Code records both "C:\" and "c:\". */
export function normalizePath(p: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(p)) return p[0]!.toUpperCase() + p.slice(1).replace(/\//g, "\\");
  return p;
}

/** Grouping key for a folder: case-insensitive on Windows. */
export const projectKey = (p: string) => (process.platform === "win32" ? normalizePath(p).toLowerCase() : p);

/** Text a person typed, or null for tool results, meta and command wrappers. */
export function userText(e: Entry): string | null {
  if (e.type !== "user" || e.isMeta || e.isSidechain) return null;
  const c = e.message?.content;
  let text: string;
  if (typeof c === "string") text = c;
  else if (Array.isArray(c)) {
    if (c.some((b) => b.type === "tool_result")) return null;
    text = c
      .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof (b as { text?: unknown }).text === "string")
      .map((b) => b.text)
      .join("\n");
  } else return null;
  text = text.trim();
  if (!text) return null;
  return text;
}

/** Slash commands are stored wrapped in tags. Returns "/name args" or null. */
export function commandOf(text: string): { name: string; args: string } | null {
  const name = text.match(/<command-name>([\s\S]*?)<\/command-name>/)?.[1]?.trim();
  if (!name) return null;
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim() ?? "";
  return { name: name.startsWith("/") ? name : `/${name}`, args };
}

/** Wrapped output of local commands and injected context, which isn't something the user typed. */
export const isWrapper = (text: string) => /^<(local-command-stdout|local-command-caveat|system-reminder|bash-input|bash-stdout|bash-stderr|user-memory-input|task-notification|persisted-output)>/.test(text);

export function assistantText(e: Entry): string {
  const c = e.message?.content;
  if (!Array.isArray(c)) return "";
  return c
    .filter((b) => b.type === "text")
    .map((b) => String((b as { text?: unknown }).text ?? ""))
    .join("\n")
    .trim();
}

export const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

export function editedPath(name: string, input: Record<string, unknown>): string | null {
  if (!EDIT_TOOLS.has(name)) return null;
  const p = input.file_path ?? input.notebook_path;
  return typeof p === "string" ? p : null;
}

/** Title from the first prompt: first line, collapsed, capped. */
export function titleFrom(text: string): string {
  const cmd = commandOf(text);
  if (cmd) return `${cmd.name} ${cmd.args}`.trim();
  const line = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return line.length > 120 ? line.slice(0, 117) + "…" : line;
}
