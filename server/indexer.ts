// Incremental index of every session transcript, in SQLite with FTS5.
// Files that only grew are read from the stored byte offset; anything else is re-read.
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { assistantText, commandOf, contextTokens, editedPath, forEachLine, isWrapper, normalizePath, projectKey, titleFrom, userText, type Entry, type Usage } from "./jsonl.js";

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const SCHEMA_VERSION = 4;

export type SessionRow = {
  id: string;
  file: string;
  project: string;
  project_key: string;
  title: string;
  ai_title: string | null;
  custom_title: string | null;
  first_prompt: string | null;
  started_at: string | null;
  last_at: string | null;
  prompts: number;
  replies: number;
  model: string | null;
  git_branch: string | null;
  entrypoint: string | null;
  output_tokens: number;
  context_tokens: number;
  has_edits: number;
  size: number;
  mtime: number;
  offset: number;
  last_msg_id: string | null;
};

export class Index {
  db: Database.Database;

  constructor(file: string) {
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    const v = this.db.pragma("user_version", { simple: true }) as number;
    if (v !== SCHEMA_VERSION) this.reset();
  }

  private reset() {
    this.db.exec(`
      DROP TABLE IF EXISTS sessions;
      DROP TABLE IF EXISTS msgs;
      DROP TABLE IF EXISTS usage;
      CREATE TABLE usage (
        session_id TEXT NOT NULL, day TEXT NOT NULL, project_key TEXT NOT NULL,
        output_tokens INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0, replies INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, day)
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, file TEXT NOT NULL, project TEXT NOT NULL, project_key TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', ai_title TEXT, custom_title TEXT, first_prompt TEXT,
        started_at TEXT, last_at TEXT, prompts INTEGER NOT NULL DEFAULT 0, replies INTEGER NOT NULL DEFAULT 0,
        model TEXT, git_branch TEXT, entrypoint TEXT, output_tokens INTEGER NOT NULL DEFAULT 0,
        context_tokens INTEGER NOT NULL DEFAULT 0, has_edits INTEGER NOT NULL DEFAULT 0,
        size INTEGER NOT NULL DEFAULT 0, mtime REAL NOT NULL DEFAULT 0, offset INTEGER NOT NULL DEFAULT 0,
        last_msg_id TEXT
      );
      CREATE INDEX sessions_project ON sessions(project_key, last_at);
      CREATE VIRTUAL TABLE msgs USING fts5(
        text, session_id UNINDEXED, uuid UNINDEXED, ts UNINDEXED, role UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    `);
    this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }

  get(id: string) {
    return this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  }

  /** Index one transcript. Returns true if anything changed. */
  indexFile(file: string): boolean {
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      return this.forget(file);
    }
    const id = path.basename(file, ".jsonl");
    const prev = this.get(id);
    if (prev && prev.file === file && prev.size === st.size && prev.mtime === st.mtimeMs) return false;
    const grew = prev && prev.file === file && st.size > prev.size && prev.offset <= st.size;
    const row: SessionRow = grew ? { ...prev } : blank(id, file);
    if (!grew && prev) {
      this.db.prepare("DELETE FROM msgs WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM usage WHERE session_id = ?").run(id);
    }

    const start = grew ? prev.offset : 0;
    const fd = fs.openSync(file, "r");
    const insert = this.db.prepare("INSERT INTO msgs (text, session_id, uuid, ts, role) VALUES (?, ?, ?, ?, ?)");
    let offset = start;
    try {
      this.db.transaction(() => {
        const days = new Map<string, { out: number; inp: number; cache: number; n: number }>();
        offset = forEachLine(fd, start, (e) =>
          apply(
            row,
            e,
            (text, role) => insert.run(text, id, e.uuid ?? "", e.timestamp ?? "", role),
            (day, u) => {
              const d = days.get(day) ?? { out: 0, inp: 0, cache: 0, n: 0 };
              d.out += u.output_tokens ?? 0;
              d.inp += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
              d.cache += u.cache_read_input_tokens ?? 0;
              d.n++;
              days.set(day, d);
            },
          ),
        );
        const up = this.db.prepare(
          `INSERT INTO usage (session_id, day, project_key, output_tokens, input_tokens, cache_read_tokens, replies) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (session_id, day) DO UPDATE SET output_tokens = output_tokens + excluded.output_tokens, input_tokens = input_tokens + excluded.input_tokens,
             cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens, replies = replies + excluded.replies, project_key = excluded.project_key`,
        );
        for (const [day, d] of days) up.run(id, day, row.project_key, d.out, d.inp, d.cache, d.n);
      })();
    } finally {
      fs.closeSync(fd);
    }
    if (!row.project) return false; // nothing usable yet, e.g. a file still being created
    row.title = row.custom_title || row.ai_title || (row.first_prompt ? titleFrom(row.first_prompt) : "Untitled session");
    row.size = st.size;
    row.mtime = st.mtimeMs;
    row.offset = offset;
    this.save(row);
    return true;
  }

  private save(r: SessionRow) {
    const cols = Object.keys(r) as (keyof SessionRow)[];
    this.db
      .prepare(`INSERT OR REPLACE INTO sessions (${cols.join(",")}) VALUES (${cols.map((c) => "@" + c).join(",")})`)
      .run(r);
  }

  forget(file: string): boolean {
    const id = path.basename(file, ".jsonl");
    const r = this.db.prepare("DELETE FROM sessions WHERE id = ? AND file = ?").run(id, file);
    if (r.changes) {
      this.db.prepare("DELETE FROM msgs WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM usage WHERE session_id = ?").run(id);
    }
    return r.changes > 0;
  }

  /** Full scan. Calls onProgress(done, total) as it goes. */
  scan(root: string, onProgress?: (done: number, total: number) => void): { changed: number; total: number } {
    const files = listTranscripts(root);
    const seen = new Set(files);
    let changed = 0;
    files.forEach((f, i) => {
      if (this.indexFile(f)) changed++;
      onProgress?.(i + 1, files.length);
    });
    // Transcripts Claude Code has since deleted.
    for (const { file } of this.db.prepare("SELECT file FROM sessions").all() as { file: string }[]) {
      if (!seen.has(file) && this.forget(file)) changed++;
    }
    return { changed, total: files.length };
  }

  close() {
    this.db.close();
  }
}

/** Top-level transcripts only. Subagent transcripts and set-aside copies are skipped. */
export function listTranscripts(root: string): string[] {
  const out: string[] = [];
  let dirs: fs.Dirent[] = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    let names: string[] = [];
    try {
      names = fs.readdirSync(path.join(root, d.name));
    } catch {
      continue;
    }
    for (const n of names) if (isTranscriptName(n)) out.push(path.join(root, d.name, n));
  }
  return out;
}

export const isTranscriptName = (n: string) => /^[0-9a-f-]{36}\.jsonl$/i.test(n);

function blank(id: string, file: string): SessionRow {
  return {
    id,
    file,
    project: "",
    project_key: "",
    title: "",
    ai_title: null,
    custom_title: null,
    first_prompt: null,
    started_at: null,
    last_at: null,
    prompts: 0,
    replies: 0,
    model: null,
    git_branch: null,
    entrypoint: null,
    output_tokens: 0,
    context_tokens: 0,
    has_edits: 0,
    size: 0,
    mtime: 0,
    offset: 0,
    last_msg_id: null,
  };
}

/** Fold one entry into the session's row; emit searchable text. */
export function apply(r: SessionRow, e: Entry, emit: (text: string, role: "user" | "assistant") => void, usage?: (day: string, u: Usage) => void) {
  if (e.type === "ai-title" && e.aiTitle) r.ai_title = e.aiTitle;
  if (e.type === "custom-title" && e.customTitle) r.custom_title = e.customTitle;
  if (e.isSidechain) return;
  if (e.cwd && !r.project) {
    r.project = normalizePath(e.cwd);
    r.project_key = projectKey(e.cwd);
  }
  if (e.entrypoint && !r.entrypoint) r.entrypoint = e.entrypoint;
  if (e.gitBranch) r.git_branch = e.gitBranch;
  if (e.timestamp && (e.type === "user" || e.type === "assistant")) {
    if (!r.started_at) r.started_at = e.timestamp;
    r.last_at = e.timestamp;
  }
  if (e.type === "user") {
    const text = userText(e);
    // Slash commands and injected notices aren't prompts.
    if (text && !isWrapper(text) && !commandOf(text)) {
      r.prompts++;
      if (!r.first_prompt) r.first_prompt = text.slice(0, 2000);
      emit(text, "user");
    }
  } else if (e.type === "assistant" && e.message) {
    const m = e.message;
    // One reply is written as several entries sharing message.id; count it once.
    if (m.id && m.id !== r.last_msg_id) {
      r.last_msg_id = m.id;
      r.replies++;
      r.output_tokens += m.usage?.output_tokens ?? 0;
      // Local day, so "today" matches the user's clock.
      if (m.usage && e.timestamp) usage?.(localDay(e.timestamp), m.usage);
    }
    if (m.model && !m.model.startsWith("<")) r.model = m.model;
    const ctx = contextTokens(m.usage);
    if (ctx) r.context_tokens = ctx;
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === "tool_use" && editedPath(String(b.name), (b.input ?? {}) as Record<string, unknown>)) r.has_edits = 1;
      }
    }
    const text = assistantText(e);
    if (text) emit(text, "assistant");
  }
}
