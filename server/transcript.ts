// A session transcript as turns for the chat view. Built from the JSONL only,
// so past and live sessions render the same way.
import fs from "node:fs";
import { commandOf, contextTokens, forEachLine, isWrapper, parseLine, readEntries, type Block, type Entry } from "./jsonl.js";

const MAX_OUTPUT = 20_000;

export type ToolView = {
  id: string;
  name: string;
  summary: string;
  input: Record<string, unknown>;
  /** +added −removed lines, for edits. */
  stat?: { add: number; del: number };
  result?: { text: string; isError: boolean; truncated: boolean; images: number };
};

export type Part = { t: "text"; text: string } | { t: "thinking"; text: string } | { t: "tool"; tool: ToolView };

export type Turn =
  | { kind: "user"; uuid: string; ts: string; text: string; images: number; command?: { name: string; args: string } }
  | { kind: "assistant"; uuid: string; ts: string; model?: string; parts: Part[]; context?: number }
  | { kind: "event"; uuid: string; ts: string; text: string };

/** `at` maps every entry uuid (search hits point at these) to its turn's index. */
export type Transcript = { turns: Turn[]; files: string[]; at: Map<string, number> };

// Built transcripts are kept briefly for paging, then dropped to keep the server small.
// A transcript that grew is extended from the last offset instead of rebuilt.
type Cached = { builder: Builder; offset: number; size: number; mtime: number; used: number };
const cache = new Map<string, Cached>();
const TTL = 60_000;
setInterval(() => {
  for (const [f, c] of cache) if (Date.now() - c.used > TTL) cache.delete(f);
}, 15_000).unref();

export function readTranscript(file: string): Transcript {
  const st = fs.statSync(file);
  let c = cache.get(file);
  if (c && (st.size < c.size || (st.size === c.size && st.mtimeMs !== c.mtime))) c = undefined; // rewritten
  if (!c) {
    c = { builder: createBuilder(), offset: 0, size: 0, mtime: 0, used: 0 };
    cache.set(file, c);
    if (cache.size > 3) cache.delete(cache.keys().next().value!);
  }
  if (st.size > c.offset) {
    const fd = fs.openSync(file, "r");
    try {
      c.offset = forEachLine(fd, c.offset, c.builder.add);
    } finally {
      fs.closeSync(fd);
    }
  }
  c.size = st.size;
  c.mtime = st.mtimeMs;
  c.used = Date.now();
  return c.builder.result();
}

/** For tests: build from JSONL text. */
export const buildFromText = (src: string) => {
  const b = createBuilder();
  for (const line of src.split("\n")) {
    const e = parseLine(line);
    if (e) b.add(e);
  }
  return b.result();
};

type Builder = { add: (e: Entry) => void; result: () => Transcript };

export function createBuilder(): Builder {
  const turns: Turn[] = [];
  const tools = new Map<string, ToolView>();
  const files = new Set<string>();
  const at = new Map<string, number>();
  // Everything Claude does between two prompts is one turn: its replies, tool calls and results.
  let current: Extract<Turn, { kind: "assistant" }> | null = null;

  return {
    add: (e) => {
      step(e);
      if (e.uuid && turns.length) at.set(e.uuid, turns.length - 1);
    },
    result: () => ({ turns, files: [...files], at }),
  };

  function step(e: Entry): void {
    if (e.isSidechain) return;
    if (e.type === "assistant" && e.message) {
      const m = e.message;
      if (!current) {
        current = { kind: "assistant", uuid: e.uuid ?? m.id ?? String(turns.length), ts: e.timestamp ?? "", model: m.model, parts: [] };
        turns.push(current);
      }
      if (m.model && !m.model.startsWith("<")) current.model = m.model;
      const ctx = contextTokens(m.usage);
      if (ctx) current.context = ctx;
      for (const b of Array.isArray(m.content) ? m.content : []) addPart(current, b, tools, files);
      return;
    }
    if (e.type === "user") {
      const c = e.message?.content;
      if (Array.isArray(c) && c.some((b) => b.type === "tool_result")) {
        for (const b of c) if (b.type === "tool_result") attachResult(tools, b as Extract<Block, { type: "tool_result" }>);
        return;
      }
      if (e.isMeta) return;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => String((b as { text?: unknown }).text ?? "")).join("\n") : "";
      const images = Array.isArray(c) ? c.filter((b) => b.type === "image").length : 0;
      const trimmed = text.trim();
      if (!trimmed && !images) return;
      const command = commandOf(trimmed);
      if (command) {
        current = null;
        turns.push({ kind: "user", uuid: e.uuid ?? "", ts: e.timestamp ?? "", text: "", images, command });
        return;
      }
      if (isWrapper(trimmed)) {
        const out =
          trimmed.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/)?.[1]?.trim() ||
          (trimmed.startsWith("<task-notification>") ? `Background task: ${trimmed.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim() ?? "finished"}` : "");
        if (out) {
          current = null;
          turns.push({ kind: "event", uuid: e.uuid ?? "", ts: e.timestamp ?? "", text: out });
        }
        return;
      }
      current = null;
      turns.push({ kind: "user", uuid: e.uuid ?? "", ts: e.timestamp ?? "", text: trimmed, images });
      return;
    }
    if (e.type === "system" && e.subtype === "compact_boundary") {
      current = null;
      turns.push({ kind: "event", uuid: e.uuid ?? "", ts: e.timestamp ?? "", text: "Conversation compacted" });
    }
  }
}

function addPart(turn: Extract<Turn, { kind: "assistant" }>, b: Block, tools: Map<string, ToolView>, files: Set<string>) {
  if (b.type === "text") {
    const text = String((b as { text?: unknown }).text ?? "").trim();
    if (text) turn.parts.push({ t: "text", text });
  } else if (b.type === "thinking") {
    const text = String((b as { thinking?: unknown }).thinking ?? "").trim();
    if (text) turn.parts.push({ t: "thinking", text });
  } else if (b.type === "tool_use" || b.type === "server_tool_use") {
    const tb = b as { id: string; name: string; input?: Record<string, unknown> };
    const full = tb.input ?? {};
    const input = clip(full);
    const tool: ToolView = { id: tb.id, name: tb.name, input, summary: summarize(tb.name, full), stat: editStat(tb.name, full) };
    const p = input.file_path ?? input.notebook_path;
    if (typeof p === "string" && /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tb.name)) files.add(p);
    tools.set(tb.id, tool);
    turn.parts.push({ t: "tool", tool });
  }
}

function attachResult(tools: Map<string, ToolView>, b: Extract<Block, { type: "tool_result" }>) {
  const tool = tools.get(b.tool_use_id);
  if (!tool) return;
  let text = "";
  let images = 0;
  if (typeof b.content === "string") text = b.content;
  else if (Array.isArray(b.content)) {
    for (const c of b.content) {
      if (c.type === "text") text += String((c as { text?: unknown }).text ?? "");
      else if (c.type === "image") images++;
    }
  }
  const truncated = text.length > MAX_OUTPUT;
  tool.result = { text: truncated ? text.slice(0, MAX_OUTPUT) : text, isError: Boolean(b.is_error), truncated, images };
}

/** Full output of one tool call, for "show all". */
export function toolOutput(file: string, toolUseId: string): string | null {
  let found: string | null = null;
  readEntries(file, (e) => {
    const c = e.message?.content;
    if (found !== null || !Array.isArray(c)) return;
    for (const b of c) {
      if (b.type !== "tool_result" || (b as { tool_use_id?: string }).tool_use_id !== toolUseId) continue;
      const content = (b as { content?: unknown }).content;
      if (typeof content === "string") found = content;
      else if (Array.isArray(content)) found = content.map((x) => (x?.type === "text" ? String(x.text ?? "") : "")).join("");
    }
  });
  return found;
}

const MAX_INPUT = 12_000;

/** Long string inputs (whole files from Write) are cut; the view marks them. */
function clip(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && v.length > MAX_INPUT) out[k] = v.slice(0, MAX_INPUT) + `\n… ${v.length - MAX_INPUT} more characters`;
    else if (Array.isArray(v)) out[k] = v.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? clip(x as Record<string, unknown>) : x));
    else out[k] = v;
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const firstLine = (s: string, n = 140) => {
  const l = s.split("\n")[0]!.trim();
  return l.length > n ? l.slice(0, n - 1) + "…" : l;
};
const lines = (s: string) => (s ? s.split("\n").length : 0);

export function summarize(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
      return str(input.file_path);
    case "NotebookEdit":
      return str(input.notebook_path);
    case "Bash":
    case "PowerShell":
      return firstLine(str(input.command));
    case "Grep":
      return `${str(input.pattern)}${input.path ? `  in ${str(input.path)}` : ""}`;
    case "Glob":
      return str(input.pattern);
    case "WebFetch":
      return str(input.url);
    case "WebSearch":
      return str(input.query);
    case "Task":
    case "Agent":
      return str(input.description) || firstLine(str(input.prompt));
    case "TodoWrite":
      return `${Array.isArray(input.todos) ? input.todos.length : 0} items`;
  }
  for (const v of Object.values(input)) if (typeof v === "string" && v.trim()) return firstLine(v);
  return "";
}

export function editStat(name: string, input: Record<string, unknown>): ToolView["stat"] {
  if (name === "Write") return { add: lines(str(input.content)), del: 0 };
  if (name === "Edit") return diffStat(str(input.old_string), str(input.new_string));
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    return input.edits.reduce<{ add: number; del: number }>(
      (acc, x) => {
        const s = diffStat(str((x as Record<string, unknown>).old_string), str((x as Record<string, unknown>).new_string));
        return { add: acc.add + s.add, del: acc.del + s.del };
      },
      { add: 0, del: 0 },
    );
  }
  return undefined;
}

/** Lines added and removed, ignoring lines common to both sides. */
function diffStat(a: string, b: string) {
  const left = a ? a.split("\n") : [];
  const right = b ? b.split("\n") : [];
  const count = new Map<string, number>();
  for (const l of left) count.set(l, (count.get(l) ?? 0) + 1);
  let same = 0;
  for (const l of right) {
    const n = count.get(l) ?? 0;
    if (n > 0) {
      same++;
      count.set(l, n - 1);
    }
  }
  return { add: right.length - same, del: left.length - same };
}
