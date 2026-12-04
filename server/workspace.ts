// Projects, groups and the workspace: one timeline across sessions, and plain-code routing
// of a message to the right session. No model calls: every token is the user's own work.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Index, SessionRow } from "./indexer.js";
import { ALIAS, saveConfig, type Config, type Group, type ProjectMeta } from "./config.js";
import { normalizePath, projectKey } from "./jsonl.js";
import { readTranscript, type Turn } from "./transcript.js";
import type { LiveManager, LiveInfo } from "./live.js";

export type Target = { kind: "project"; key: string } | { kind: "group"; id: string };

export type ProjectView = { key: string; path: string; sessions: number; last_at: string | null; output_tokens: number; manual: boolean } & ProjectMeta;

export class WorkspaceError extends Error {}

export class Workspace {
  constructor(
    private config: Config,
    private index: Index,
    private live: LiveManager,
  ) {}

  private save() {
    saveConfig(this.config);
  }

  // ---------- projects ----------

  projects(): ProjectView[] {
    const rows = this.index.db
      .prepare(
        `SELECT project_key AS key, project AS path, COUNT(*) AS sessions, MAX(last_at) AS last_at, SUM(output_tokens) AS output_tokens
         FROM sessions WHERE id NOT IN (SELECT value FROM json_each(?)) GROUP BY project_key ORDER BY last_at DESC`,
      )
      .all(JSON.stringify(Object.keys(this.config.sessionGroups))) as Omit<ProjectView, "manual">[];
    const seen = new Set(rows.map((r) => r.key));
    const out: ProjectView[] = rows.map((r) => ({ ...r, manual: false, ...this.config.projects[r.key] }));
    for (const f of this.config.folders) {
      const key = projectKey(f);
      if (!seen.has(key)) out.push({ key, path: normalizePath(f), sessions: 0, last_at: null, output_tokens: 0, manual: true, ...this.config.projects[key] });
    }
    return out;
  }

  projectPath(key: string): string | undefined {
    return this.projects().find((p) => p.key === key)?.path;
  }

  addFolder(p: string): ProjectView {
    const dir = normalizePath(path.resolve(p.trim().replace(/^["']|["']$/g, "")));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new WorkspaceError(`No folder at ${dir}`);
    const key = projectKey(dir);
    if (!this.config.folders.some((f) => projectKey(f) === key)) {
      this.config.folders.push(dir);
      this.save();
    }
    return this.projects().find((x) => x.key === key)!;
  }

  setMeta(key: string, meta: ProjectMeta) {
    const m: ProjectMeta = { ...this.config.projects[key] };
    if (meta.alias !== undefined) m.alias = this.checkAlias(meta.alias, { project: key }) || undefined;
    if (meta.section !== undefined) m.section = meta.section.trim().slice(0, 40) || undefined;
    if (meta.hidden !== undefined) m.hidden = meta.hidden || undefined;
    this.config.projects[key] = m;
    this.save();
  }

  /** Aliases are unique across projects and groups. Returns the cleaned alias. */
  private checkAlias(alias: string, self: { project?: string; group?: string }): string {
    const a = alias.trim().replace(/^@/, "").toLowerCase();
    if (!a) return "";
    if (!ALIAS.test(a)) throw new WorkspaceError("Aliases are letters, numbers, dots, dashes and underscores, up to 32 characters.");
    const taken =
      Object.entries(this.config.projects).some(([k, m]) => k !== self.project && m.alias === a) || this.config.groups.some((g) => g.id !== self.group && g.alias === a);
    if (taken) throw new WorkspaceError(`@${a} is already used.`);
    return a;
  }

  // ---------- groups ----------

  groups(): (Group & { sessions: number; last_at: string | null })[] {
    return this.config.groups.map((g) => {
      const ids = this.groupSessionIds(g.id);
      const rows = ids.map((id) => this.index.get(id)).filter(Boolean) as SessionRow[];
      return { ...g, sessions: rows.length, last_at: rows.reduce<string | null>((m, r) => (r.last_at && (!m || r.last_at > m) ? r.last_at : m), null) };
    });
  }

  group(id: string): Group | undefined {
    return this.config.groups.find((g) => g.id === id);
  }

  saveGroup(input: Partial<Group> & { name: string; primary: string; dirs: string[] }): Group {
    const name = input.name.trim().slice(0, 60);
    if (!name) throw new WorkspaceError("Give the group a name.");
    const dirs = [input.primary, ...input.dirs].map((d) => normalizePath(path.resolve(d.trim())));
    for (const d of dirs) if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new WorkspaceError(`No folder at ${d}`);
    const [primary, ...rest] = dirs;
    const unique = [...new Map(rest.filter((d) => projectKey(d) !== projectKey(primary!)).map((d) => [projectKey(d), d])).values()];
    if (!unique.length) throw new WorkspaceError("A group needs at least two folders.");
    const existing = input.id ? this.group(input.id) : undefined;
    const g: Group = { id: existing?.id ?? crypto.randomUUID(), name, primary: primary!, dirs: unique, section: input.section?.trim() || undefined };
    g.alias = input.alias !== undefined ? this.checkAlias(input.alias, { group: g.id }) || undefined : existing?.alias;
    this.config.groups = existing ? this.config.groups.map((x) => (x.id === g.id ? g : x)) : [...this.config.groups, g];
    this.save();
    return g;
  }

  deleteGroup(id: string) {
    this.config.groups = this.config.groups.filter((g) => g.id !== id);
    // Its sessions go back to the primary folder's list.
    for (const [s, gid] of Object.entries(this.config.sessionGroups)) if (gid === id) delete this.config.sessionGroups[s];
    this.save();
  }

  groupSessionIds(id: string) {
    return Object.entries(this.config.sessionGroups)
      .filter(([, g]) => g === id)
      .map(([s]) => s);
  }

  groupOf(sessionId: string): Group | undefined {
    const gid = this.config.sessionGroups[sessionId];
    return gid ? this.group(gid) : undefined;
  }

  markGroupSession(sessionId: string, groupId: string) {
    this.config.sessionGroups[sessionId] = groupId;
    this.save();
  }

  // ---------- routing ----------

  /** Where a workspace message goes: the target's live session, else a recent one to resume, else a new one. */
  plan(t: Target): { kind: "live"; id: string } | { kind: "resume"; id: string } | { kind: "new"; cwd: string; addDirs: string[]; group?: string } {
    const live = this.live.list();
    const cutoff = new Date(Date.now() - this.config.resumeWithinHours * 3600_000).toISOString();
    if (t.kind === "group") {
      const g = this.group(t.id);
      if (!g) throw new WorkspaceError("That group no longer exists.");
      const ids = new Set(this.groupSessionIds(g.id));
      const l = pickLive(live.filter((x) => ids.has(x.id)));
      if (l) return { kind: "live", id: l.id };
      const recent = [...ids].map((id) => this.index.get(id)).filter((r): r is SessionRow => !!r && !!r.last_at && r.last_at >= cutoff).sort(byLast)[0];
      if (recent) return { kind: "resume", id: recent.id };
      return { kind: "new", cwd: g.primary, addDirs: g.dirs, group: g.id };
    }
    const cwd = this.projectPath(t.key);
    if (!cwd) throw new WorkspaceError("That project isn't known.");
    const grouped = this.config.sessionGroups;
    const l = pickLive(live.filter((x) => x.key === t.key && !grouped[x.id]));
    if (l) return { kind: "live", id: l.id };
    const recent = this.index.db
      .prepare("SELECT * FROM sessions WHERE project_key = ? AND last_at >= ? ORDER BY last_at DESC LIMIT 20")
      .all(t.key, cutoff)
      .find((r) => !grouped[(r as SessionRow).id]) as SessionRow | undefined;
    if (recent) return { kind: "resume", id: recent.id };
    return { kind: "new", cwd, addDirs: [] };
  }

  /** Parses a leading "@alias " into a target. */
  parseAlias(text: string): { target: Target; rest: string } | null {
    const m = text.match(/^@([a-z0-9][a-z0-9._-]{0,31})\s+([\s\S]+)$/i);
    if (!m) return null;
    const a = m[1]!.toLowerCase();
    const g = this.config.groups.find((x) => x.alias === a);
    if (g) return { target: { kind: "group", id: g.id }, rest: m[2]! };
    const key = Object.entries(this.config.projects).find(([, p]) => p.alias === a)?.[0];
    if (key) return { target: { kind: "project", key }, rest: m[2]! };
    return null;
  }

  label(sessionId: string, cwd: string): { tag: string; target: Target } {
    const g = this.groupOf(sessionId);
    if (g) return { tag: g.alias ?? g.name, target: { kind: "group", id: g.id } };
    const key = projectKey(cwd);
    return { tag: this.config.projects[key]?.alias ?? path.basename(cwd), target: { kind: "project", key } };
  }

  // ---------- timeline ----------

  /** Recent turns from live sessions and sessions active in the last day, oldest first. */
  timeline(o: { perSession?: number; limit?: number } = {}) {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const liveIds = new Set(this.live.list().map((l) => l.id));
    const rows = this.index.db.prepare("SELECT * FROM sessions WHERE last_at >= ? ORDER BY last_at DESC LIMIT 12").all(since) as SessionRow[];
    for (const id of liveIds) if (!rows.some((r) => r.id === id)) {
      const r = this.index.get(id);
      if (r) rows.push(r);
    }
    const out: { sessionId: string; title: string; tag: string; target: Target; project: string; turn: Turn }[] = [];
    for (const r of rows) {
      let turns: Turn[];
      try {
        turns = readTranscript(r.file).turns;
      } catch {
        continue;
      }
      const { tag, target } = this.label(r.id, r.project);
      for (const turn of turns.slice(-(o.perSession ?? 20))) if (turn.ts) out.push({ sessionId: r.id, title: r.title, tag, target, project: r.project, turn });
    }
    out.sort((a, b) => (a.turn.ts < b.turn.ts ? -1 : a.turn.ts > b.turn.ts ? 1 : 0));
    return out.slice(-(o.limit ?? 120));
  }
}

const byLast = (a: SessionRow, b: SessionRow) => ((b.last_at ?? "") > (a.last_at ?? "") ? 1 : -1);

/** Prefer a session that can take a message now. */
function pickLive(ls: LiveInfo[]): LiveInfo | undefined {
  const rank = (l: LiveInfo) => (l.state === "idle" ? 0 : l.state === "running" ? 1 : 2);
  return [...ls].sort((a, b) => rank(a) - rank(b) || b.lastActivity - a.lastActivity)[0];
}
