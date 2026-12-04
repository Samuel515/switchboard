import Fastify from "fastify";
import cookie from "@fastify/cookie";
import fstatic from "@fastify/static";
import websocket from "@fastify/websocket";
import chokidar from "chokidar";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Index, isTranscriptName } from "./indexer.js";
import { dataDir, ensureDataDir, projectsDir } from "./paths.js";
import { guard, loadToken } from "./security.js";
import { readTranscript, toolOutput } from "./transcript.js";
import { search } from "./search.js";
import { retention } from "./claude-settings.js";

export type StartOptions = { port?: number; open?: boolean };

export async function start(opts: StartOptions = {}) {
  const dir = ensureDataDir();
  const token = loadToken(dir);
  const index = new Index(path.join(dir, "index.db"));
  const app = Fastify({ logger: false, forceCloseConnections: true });
  let port = opts.port ?? 4317;

  await app.register(cookie);
  guard(app, token, () => port);
  await app.register(websocket);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = [path.join(here, "public"), path.join(here, "..", "dist", "public")].find((d) => fs.existsSync(path.join(d, "index.html")));
  if (publicDir) await app.register(fstatic, { root: publicDir, wildcard: false });

  // ---------- indexing ----------
  const status = { indexing: true, done: 0, total: 0 };
  const sockets = new Set<{ send: (s: string) => void; close: () => void }>();
  let watcher: ReturnType<typeof chokidar.watch> | null = null;
  let stopped = false;
  const broadcast = (msg: object) => {
    const s = JSON.stringify(msg);
    for (const ws of sockets) ws.send(s);
  };

  const pending = new Set<string>();
  let flushTimer: NodeJS.Timeout | null = null;
  const queue = (file: string) => {
    if (!isTranscriptName(path.basename(file))) return;
    pending.add(file);
    flushTimer ??= setTimeout(() => {
      flushTimer = null;
      const ids: string[] = [];
      for (const f of pending) if (index.indexFile(f)) ids.push(path.basename(f, ".jsonl"));
      pending.clear();
      if (ids.length) broadcast({ type: "sessions-changed", ids });
    }, 400);
  };

  // ---------- API ----------
  app.get("/api/status", async () => ({ ...status, retention: retention(), projectsDir: projectsDir(), dataDir: dataDir() }));

  app.get("/api/projects", async () =>
    index.db
      .prepare(
        `SELECT project_key AS key, project AS path, COUNT(*) AS sessions, MAX(last_at) AS last_at, SUM(output_tokens) AS output_tokens
         FROM sessions GROUP BY project_key ORDER BY last_at DESC`,
      )
      .all(),
  );

  app.get<{ Querystring: { project?: string } }>("/api/sessions", async (req) => {
    const cols = "id, project, project_key, title, started_at, last_at, prompts, replies, model, git_branch, entrypoint, output_tokens, context_tokens, has_edits";
    return req.query.project
      ? index.db.prepare(`SELECT ${cols} FROM sessions WHERE project_key = ? ORDER BY last_at DESC`).all(req.query.project)
      : index.db.prepare(`SELECT ${cols} FROM sessions ORDER BY last_at DESC LIMIT 200`).all();
  });

  // Turns come in pages: the newest `limit` by default, `before` for older ones, `around` to land on a search hit.
  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string; around?: string } }>("/api/sessions/:id", async (req, reply) => {
    const s = index.get(req.params.id);
    if (!s) return reply.code(404).send({ error: "No such session. Claude Code's cleanup may have deleted it." });
    let t;
    try {
      t = readTranscript(s.file);
    } catch {
      return reply.code(410).send({ error: "The transcript file is gone." });
    }
    const total = t.turns.length;
    const limit = Math.min(1000, Math.max(20, Number(req.query.limit) || 150));
    let end = req.query.before !== undefined ? Math.max(0, Math.min(total, Number(req.query.before))) : total;
    let focus: string | undefined;
    if (req.query.around) {
      const i = t.at.get(req.query.around);
      if (i !== undefined) {
        end = Math.min(total, i + Math.floor(limit / 3));
        focus = t.turns[i]!.uuid;
      }
    }
    const start = Math.max(0, end - limit);
    return { session: s, files: t.files, total, start, focus, turns: t.turns.slice(start, end) };
  });

  app.get<{ Params: { id: string; tool: string } }>("/api/sessions/:id/tools/:tool", async (req, reply) => {
    const s = index.get(req.params.id);
    const out = s ? toolOutput(s.file, req.params.tool) : null;
    return out === null ? reply.code(404).send({ error: "Not found" }) : { text: out };
  });

  app.get<{ Querystring: { q?: string; project?: string; session?: string; edits?: string; from?: string; to?: string; model?: string } }>("/api/search", async (req) => {
    const q = req.query;
    if (!q.q?.trim()) return [];
    return search(index.db, { q: q.q, project: q.project || undefined, session: q.session || undefined, limit: q.session ? 500 : 80, edits: q.edits === "1", from: q.from || undefined, to: q.to || undefined, model: q.model || undefined });
  });

  app.get("/ws", { websocket: true }, (socket) => {
    const ws = { send: (s: string) => socket.send(s), close: () => socket.terminate() };
    sockets.add(ws);
    socket.send(JSON.stringify({ type: "status", ...status }));
    socket.on("close", () => sockets.delete(ws));
  });


  // ---------- listen ----------
  await app.listen({ host: "127.0.0.1", port });
  port = (app.server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/?t=${token}`;

  // Index after listening, so the UI is usable while the first scan runs.
  setImmediate(() => {
    if (stopped) return;
    const t0 = Date.now();
    let lastSent = 0;
    const r = index.scan(projectsDir(), (done, total) => {
      Object.assign(status, { done, total });
      if (Date.now() - lastSent > 250) {
        lastSent = Date.now();
        broadcast({ type: "status", ...status });
      }
    });
    status.indexing = false;
    broadcast({ type: "status", ...status });
    broadcast({ type: "sessions-changed", ids: [] });
    log(`indexed ${r.total} transcripts (${r.changed} changed) in ${Date.now() - t0} ms`);

    if (stopped) return;
    watcher = chokidar
      .watch(projectsDir(), { ignoreInitial: true, depth: 1, awaitWriteFinish: false })
      .on("add", queue)
      .on("change", queue)
      .on("unlink", (f) => {
        if (isTranscriptName(path.basename(f)) && index.forget(f)) broadcast({ type: "sessions-changed", ids: [path.basename(f, ".jsonl")] });
      });
  });

  const stop = async () => {
    stopped = true;
    await watcher?.close();
    for (const ws of sockets) ws.close();
    // A clean close can wait on upgraded sockets; don't let quitting hang on them.
    const closing = app.close();
    const timeout = new Promise((r) => setTimeout(r, 2000).unref());
    if ((await Promise.race([closing.then(() => "closed"), timeout])) !== "closed") app.server.closeAllConnections();
    index.close();
  };
  return { url, port, stop };
}

function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try {
    fs.appendFileSync(path.join(dataDir(), "logs", "server.log"), line);
  } catch {}
}

// Run directly (dev): tsx server/index.ts
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const portArg = process.argv.indexOf("--port");
  start({ port: portArg > 0 ? Number(process.argv[portArg + 1]) : undefined }).then(({ url }) => console.log(`Switchboard: ${url}`));
}
