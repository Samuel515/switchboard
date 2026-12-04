import type Database from "better-sqlite3";

export type Hit = { session_id: string; uuid: string; ts: string; role: string; snippet: string; title: string; project: string; project_key: string; last_at: string };

export type SearchOpts = { q: string; project?: string; session?: string; edits?: boolean; from?: string; to?: string; model?: string; limit?: number };

/** Words become quoted terms; the last one also matches as a prefix. */
export function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}_.\-/]+/gu)?.map((w) => w.replace(/"/g, "")).filter(Boolean) ?? [];
  if (!words.length) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}

export function search(db: Database.Database, o: SearchOpts): Hit[] {
  const match = ftsQuery(o.q);
  if (!match) return [];
  const where = ["msgs MATCH @match"];
  if (o.project) where.push("s.project_key = @project");
  if (o.session) where.push("m.session_id = @session");
  if (o.edits) where.push("s.has_edits = 1");
  if (o.from) where.push("m.ts >= @from");
  if (o.to) where.push("m.ts <= @to");
  if (o.model) where.push("s.model LIKE @model");
  return db
    .prepare(
      `SELECT m.session_id, m.uuid, m.ts, m.role, snippet(msgs, 0, char(1), char(2), '…', 14) AS snippet,
              s.title, s.project, s.project_key, s.last_at
       FROM msgs m JOIN sessions s ON s.id = m.session_id
       WHERE ${where.join(" AND ")}
       ORDER BY ${o.session ? "m.ts" : "rank"} LIMIT @limit`,
    )
    .all(
      Object.fromEntries(
        Object.entries({ match, project: o.project, session: o.session, from: o.from, to: o.to, model: o.model ? `%${o.model}%` : undefined, limit: o.limit ?? 80 }).filter(([, v]) => v !== undefined),
      ),
    ) as Hit[];
}
