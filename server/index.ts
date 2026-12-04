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
import { LiveError, LiveManager, runningElsewhere, type LiveInfo } from "./live.js";
import { DEFAULT_ASK_TEXT, EDITABLE, loadConfig, saveConfig } from "./config.js";
import { AttachmentError, convert, saveAttachment } from "./attachments.js";
import { flush as flushDrafts, getDraft, setDraft } from "./drafts.js";
import { loadTips } from "./tips.js";
import { findClaude } from "./claude-bin.js";
import { normalizePath, projectKey } from "./jsonl.js";
import { Permissions, writeHookSettings, type Decision } from "./hooks.js";
import { Workspace, WorkspaceError, type Target } from "./workspace.js";
import crypto from "node:crypto";

export type StartOptions = { port?: number; open?: boolean };

export async function start(opts: StartOptions = {}) {
  const dir = ensureDataDir();
  const token = loadToken(dir);
  const index = new Index(path.join(dir, "index.db"));
  const app = Fastify({ logger: false, forceCloseConnections: true });
  let port = opts.port ?? 4317;

  await app.register(cookie);
  // Per run: lets our own claude processes call /hooks. Lives only in their environment.
  const hookToken = crypto.randomBytes(24).toString("hex");
  guard(app, token, () => port, hookToken);
  await app.register(websocket);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = [path.join(here, "public"), path.join(here, "..", "dist", "public")].find((d) => fs.existsSync(path.join(d, "index.html")));
  if (publicDir) await app.register(fstatic, { root: publicDir, wildcard: false });

  // ---------- indexing ----------
  const status = { indexing: true, done: 0, total: 0 };
  type Client = { send: (s: string) => void; close: () => void; attached?: string };
  const sockets = new Set<Client>();
  let watcher: ReturnType<typeof chokidar.watch> | null = null;
  let stopped = false;
  const broadcast = (msg: object) => {
    const s = JSON.stringify(msg);
    for (const ws of sockets) ws.send(s);
  };

  // ---------- live sessions ----------
  const config = loadConfig();
  let settingsFile: string | undefined;
  const permissions = new Permissions((id) => live.touch(id));
  const live = new LiveManager(() => config, {
    settingsFile: () => settingsFile,
    env: { SB_HOOK_TOKEN: hookToken },
    permissionOf: (id) => permissions.pending(id),
    groupOf: (id) => config.sessionGroups[id],
  });
  const workspace = new Workspace(config, index, live);
  /** The "ask, don't guess" instruction for a folder, unless it's off globally or for that project. */
  const askFor = (cwd: string) => (config.askDontGuess && !config.projects[projectKey(cwd)]?.askOff ? config.askText.trim() || DEFAULT_ASK_TEXT : undefined);
  live.on("turn-done", (l: LiveInfo) => broadcast({ type: "turn-done", id: l.id, error: l.error ?? null }));
  live.on("change", () => broadcast({ type: "live", list: live.list() }));
  live.on("data", (id: string, data: string) => {
    const s = JSON.stringify({ type: "term", id, data });
    for (const ws of sockets) if (ws.attached === id) ws.send(s);
  });
  live.on("exit", (id: string) => {
    permissions.drop(id);
    // The transcript's last lines may land just before exit.
    const row = index.get(id);
    if (row) queue(row.file);
  });

  const pending = new Set<string>();
  let flushTimer: NodeJS.Timeout | null = null;
  const queue = (file: string) => {
    if (stopped || !isTranscriptName(path.basename(file))) return;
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
  app.get("/api/status", async () => {
    const bin = findClaude();
    return { ...status, retention: retention(), projectsDir: projectsDir(), dataDir: dataDir(), rss: Math.round(process.memoryUsage().rss / 1048576), claude: bin ? { source: bin.source, version: bin.version ?? null } : null };
  });

  app.get("/api/projects", async () => workspace.projects());
  app.get("/api/groups", async () => workspace.groups());

  app.get<{ Querystring: { project?: string; group?: string } }>("/api/sessions", async (req) => {
    const cols = "id, project, project_key, title, started_at, last_at, prompts, replies, model, git_branch, entrypoint, output_tokens, context_tokens, has_edits";
    // Group sessions are listed under their group, not their primary folder.
    const grouped = JSON.stringify(Object.keys(config.sessionGroups));
    if (req.query.group) {
      const ids = JSON.stringify(workspace.groupSessionIds(req.query.group));
      return index.db.prepare(`SELECT ${cols} FROM sessions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY last_at DESC`).all(ids);
    }
    return req.query.project
      ? index.db.prepare(`SELECT ${cols} FROM sessions WHERE project_key = ? AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY last_at DESC`).all(req.query.project, grouped)
      : index.db.prepare(`SELECT ${cols} FROM sessions ORDER BY last_at DESC LIMIT 200`).all();
  });

  // Turns come in pages: the newest `limit` by default, `before` for older ones, `around` to land on a search hit.
  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string; around?: string } }>("/api/sessions/:id", async (req, reply) => {
    const s = index.get(req.params.id);
    const l = live.get(req.params.id);
    const group = config.sessionGroups[req.params.id] ?? null;
    if (!s && l) return { session: liveRow(l), files: [], total: 0, start: 0, turns: [], live: l, group };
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
    return { session: s, files: t.files, total, start, focus, turns: t.turns.slice(start, end), live: l ?? null, group };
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

  // ---------- live session API ----------
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, e: unknown) => {
    if (e instanceof LiveError) return reply.code(e.code === "no-claude" || e.code === "bad-cwd" ? 400 : 409).send({ error: e.message, code: e.code, detail: e.detail });
    throw e;
  };

  app.get("/api/live", async () => {
    const bin = findClaude();
    return { list: live.list(), claude: bin ? { path: bin.path, source: bin.source, version: bin.version } : null, config };
  });

  app.post<{ Body: { cwd?: string; group?: string } }>("/api/sessions/new", async (req, reply) => {
    try {
      if (req.body?.group) {
        const g = workspace.group(req.body.group);
        if (!g) return reply.code(404).send({ error: "That group no longer exists." });
        const l = live.start({ cwd: g.primary, addDirs: g.dirs, appendSystemPrompt: askFor(g.primary) });
        workspace.markGroupSession(l.id, g.id);
        live.touch(l.id);
        return l;
      }
      const cwd = typeof req.body?.cwd === "string" ? normalizePath(req.body.cwd) : "";
      if (!cwd) return reply.code(400).send({ error: "No folder given." });
      return live.start({ cwd, appendSystemPrompt: askFor(cwd) });
    } catch (e) {
      return fail(reply, e);
    }
  });

  // ---------- workspace ----------
  const wsFail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, e: unknown) => {
    if (e instanceof WorkspaceError) return reply.code(400).send({ error: e.message });
    return fail(reply, e);
  };

  app.post<{ Body: { path?: string } }>("/api/projects/add", async (req, reply) => {
    try {
      return workspace.addFolder(String(req.body?.path ?? ""));
    } catch (e) {
      return wsFail(reply, e);
    }
  });

  app.post<{ Body: { key?: string; alias?: string; section?: string; hidden?: boolean } }>("/api/projects/meta", async (req, reply) => {
    const b = req.body ?? {};
    if (!b.key) return reply.code(400).send({ error: "No project." });
    try {
      workspace.setMeta(b.key, { alias: b.alias, section: b.section, hidden: b.hidden });
      return { ok: true };
    } catch (e) {
      return wsFail(reply, e);
    }
  });

  app.post<{ Body: { id?: string; name?: string; alias?: string; primary?: string; dirs?: string[]; section?: string } }>("/api/groups", async (req, reply) => {
    const b = req.body ?? {};
    try {
      return workspace.saveGroup({ id: b.id, name: String(b.name ?? ""), alias: b.alias, primary: String(b.primary ?? ""), dirs: Array.isArray(b.dirs) ? b.dirs.map(String) : [], section: b.section });
    } catch (e) {
      return wsFail(reply, e);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/groups/:id", async (req) => {
    workspace.deleteGroup(req.params.id);
    return { ok: true };
  });

  app.get("/api/timeline", async () => workspace.timeline());

  /** What a workspace message to this target would do, shown under the composer before sending. */
  app.post<{ Body: { target?: Target } }>("/api/route/plan", async (req, reply) => {
    if (!req.body?.target) return reply.code(400).send({ error: "No target." });
    try {
      const plan = workspace.plan(req.body.target);
      return plan.kind === "new" ? { kind: "new" } : { kind: plan.kind, id: plan.id, title: index.get(plan.id)?.title ?? "New session" };
    } catch (e) {
      return wsFail(reply, e);
    }
  });

  /** One message from the workspace composer: "@alias rest" or an explicit target. */
  app.post<{ Body: { text?: string; target?: Target; force?: boolean } }>("/api/route", async (req, reply) => {
    let text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    let target = req.body?.target;
    const parsed = workspace.parseAlias(text);
    if (parsed) {
      target = parsed.target;
      text = parsed.rest.trim();
    }
    if (!text) return reply.code(400).send({ error: "Nothing to send." });
    if (!target) return reply.code(400).send({ error: "Pick a project, or start the message with @alias." });
    try {
      const plan = workspace.plan(target);
      let id: string;
      if (plan.kind === "new") {
        const l = live.start({ cwd: plan.cwd, addDirs: plan.addDirs, appendSystemPrompt: askFor(plan.cwd) });
        if (plan.group) {
          workspace.markGroupSession(l.id, plan.group);
          live.touch(l.id);
        }
        id = l.id;
      } else {
        id = plan.id;
        if (plan.kind === "resume") await resume(id, Boolean(req.body?.force));
      }
      live.send(id, text);
      return { id, action: plan.kind, target };
    } catch (e) {
      return wsFail(reply, e);
    }
  });

  /** Resume, after checking the session isn't open in VS Code, the desktop app or a terminal. */
  async function resume(id: string, force: boolean): Promise<LiveInfo> {
    if (live.isLive(id)) return live.get(id)!;
    const row = index.get(id);
    if (!row) throw new LiveError("not-live", "No such session.");
    if (!force) {
      const elsewhere = (await runningElsewhere()).find((x) => x.sessionId === id);
      const recent = Date.now() - row.mtime < 60_000;
      if (elsewhere || recent) {
        throw new LiveError(
          "elsewhere",
          elsewhere
            ? "This session is open somewhere else (VS Code, the desktop app or a terminal). Two copies writing one session can damage it."
            : "This session changed less than a minute ago, so it may be open somewhere else. Two copies writing one session can damage it.",
          { pid: elsewhere?.pid, status: elsewhere?.status },
        );
      }
    }
    const g = workspace.groupOf(id);
    return live.start({ cwd: g?.primary ?? row.project, resume: id, addDirs: g?.dirs, appendSystemPrompt: askFor(g?.primary ?? row.project) });
  }

  app.post<{ Params: { id: string }; Body: { force?: boolean } }>("/api/sessions/:id/resume", async (req, reply) => {
    try {
      return await resume(req.params.id, Boolean(req.body?.force));
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post<{ Params: { id: string }; Body: { text?: string; force?: boolean } }>("/api/sessions/:id/send", async (req, reply) => {
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text) return reply.code(400).send({ error: "Nothing to send." });
    try {
      await resume(req.params.id, Boolean(req.body?.force));
      return live.send(req.params.id, text);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post<{ Params: { id: string }; Body: { force?: boolean } }>("/api/sessions/:id/stop", async (req, reply) => {
    const l = live.get(req.params.id);
    if (!l) return { stopped: true };
    if (!live.stop(req.params.id, { force: Boolean(req.body?.force) })) return reply.code(409).send({ error: "Claude is in the middle of a turn.", code: "running" });
    return { stopping: true };
  });

  // Claude Code hooks (see hooks.ts). Answers fast, except permission requests, which wait for the user.
  app.post("/hooks", { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const p = (req.body ?? {}) as Record<string, unknown>;
    const id = String(p.session_id ?? "");
    const event = String(p.hook_event_name ?? "");
    if (!live.isLive(id)) return {};
    if (event === "PermissionRequest") {
      // Claude Code drops the request when the user answers in the terminal first.
      const closed = new Promise<void>((r) => reply.raw.on("close", () => !reply.raw.writableEnded && r()));
      return permissions.hold(p, closed);
    }
    live.hook(id, event, p);
    return {};
  });

  app.post<{ Params: { id: string }; Body: { reqId?: string; decision?: Decision } }>("/api/sessions/:id/permission", async (req, reply) => {
    const d = req.body?.decision;
    if (!req.body?.reqId || (d !== "allow" && d !== "always" && d !== "deny")) return reply.code(400).send({ error: "Bad decision." });
    if (!permissions.decide(req.params.id, req.body.reqId, d)) return reply.code(410).send({ error: "That request was already answered, probably in the terminal." });
    return { ok: true };
  });

  // ---------- M5: drafts, attachments, settings, usage, tips, commands ----------
  app.get<{ Params: { key: string } }>("/api/drafts/:key", async (req) => ({ text: getDraft(req.params.key) }));
  app.put<{ Params: { key: string }; Body: { text?: string } }>("/api/drafts/:key", async (req) => {
    setDraft(req.params.key, String(req.body?.text ?? ""));
    return { ok: true };
  });

  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 50 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.post<{ Querystring: { name?: string; project?: string }; Body: Buffer }>("/api/attachments", { bodyLimit: 50 * 1024 * 1024 }, async (req, reply) => {
    try {
      return saveAttachment(req.query.project ?? "workspace", String(req.query.name ?? "file"), req.body);
    } catch (e) {
      if (e instanceof AttachmentError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  });
  app.post<{ Body: { path?: string } }>("/api/attachments/convert", async (req, reply) => {
    try {
      return await convert(String(req.body?.path ?? ""));
    } catch (e) {
      if (e instanceof AttachmentError) return reply.code(400).send({ error: e.message });
      return reply.code(400).send({ error: "That file couldn't be converted. Send the original instead." });
    }
  });

  app.get("/api/settings", async () => {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(EDITABLE)) out[k] = config[k];
    return { ...out, defaultAskText: DEFAULT_ASK_TEXT };
  });
  app.post<{ Body: Record<string, unknown> }>("/api/settings", async (req, reply) => {
    const b = req.body ?? {};
    for (const [k, v] of Object.entries(b)) {
      const ok = EDITABLE[k];
      if (!ok) return reply.code(400).send({ error: `Unknown setting: ${k}` });
      if (!ok(v)) return reply.code(400).send({ error: `That value doesn't work for ${k}.` });
    }
    Object.assign(config, b);
    saveConfig(config);
    return { ok: true };
  });
  app.post<{ Body: { key?: string; askOff?: boolean } }>("/api/projects/ask", async (req, reply) => {
    if (!req.body?.key) return reply.code(400).send({ error: "No project." });
    config.projects[req.body.key] = { ...config.projects[req.body.key], askOff: req.body.askOff || undefined };
    saveConfig(config);
    return { ok: true };
  });

  app.get<{ Querystring: { days?: string } }>("/api/usage", async (req) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const since = new Date(Date.now() - days * 86400_000);
    const from = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, "0")}-${String(since.getDate()).padStart(2, "0")}`;
    return {
      byDay: index.db
        .prepare("SELECT day, SUM(output_tokens) output, SUM(input_tokens) input, SUM(cache_read_tokens) cached, SUM(replies) replies FROM usage WHERE day >= ? GROUP BY day ORDER BY day")
        .all(from),
      byProject: index.db
        .prepare(
          `SELECT u.project_key key, MAX(s.project) path, SUM(u.output_tokens) output, SUM(u.input_tokens) input, SUM(u.cache_read_tokens) cached, COUNT(DISTINCT u.session_id) sessions
           FROM usage u LEFT JOIN sessions s ON s.id = u.session_id WHERE u.day >= ? GROUP BY u.project_key ORDER BY output DESC`,
        )
        .all(from),
      bySession: index.db
        .prepare(
          `SELECT u.session_id id, s.title, s.project, SUM(u.output_tokens) output, SUM(u.input_tokens) input, SUM(u.cache_read_tokens) cached
           FROM usage u LEFT JOIN sessions s ON s.id = u.session_id WHERE u.day >= ? GROUP BY u.session_id ORDER BY output DESC LIMIT 15`,
        )
        .all(from),
    };
  });

  app.get("/api/tips", async () => (config.tips ? loadTips().filter((t) => !config.dismissedTips.includes(t.id)) : []));

  app.post<{ Params: { id: string }; Body: { command?: string; force?: boolean } }>("/api/sessions/:id/command", async (req, reply) => {
    const cmd = String(req.body?.command ?? "").trim();
    if (!/^\/(compact|clear|context|cost)( .*)?$/.test(cmd)) return reply.code(400).send({ error: "Only /compact, /clear, /context and /cost can be sent from here." });
    try {
      await resume(req.params.id, Boolean(req.body?.force));
      return live.command(req.params.id, cmd);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.get("/ws", { websocket: true }, (socket) => {
    const ws: Client = { send: (s: string) => socket.send(s), close: () => socket.terminate() };
    sockets.add(ws);
    socket.send(JSON.stringify({ type: "status", ...status }));
    socket.send(JSON.stringify({ type: "live", list: live.list() }));
    socket.on("message", (raw: Buffer) => {
      let m: { type?: string; id?: string; data?: string; cols?: number; rows?: number };
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.type === "attach" && typeof m.id === "string") {
        ws.attached = m.id;
        socket.send(JSON.stringify({ type: "term-reset", id: m.id, data: live.replay(m.id), size: live.size(m.id) ?? null }));
      } else if (m.type === "detach") ws.attached = undefined;
      else if (m.type === "input" && m.id && typeof m.data === "string" && m.id === ws.attached) live.input(m.id, m.data);
      else if (m.type === "resize" && m.id && m.id === ws.attached) live.resize(m.id, Number(m.cols), Number(m.rows));
    });
    socket.on("close", () => sockets.delete(ws));
  });


  // ---------- listen ----------
  await app.listen({ host: "127.0.0.1", port });
  port = (app.server.address() as { port: number }).port;
  settingsFile = writeHookSettings(dir, port);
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
    await live.stopAll();
    flushDrafts();
    if (flushTimer) clearTimeout(flushTimer);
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

/** A session that's live but has no transcript yet (no prompt sent). */
function liveRow(l: LiveInfo) {
  return {
    id: l.id,
    project: normalizePath(l.cwd),
    project_key: projectKey(l.cwd),
    title: "New session",
    started_at: new Date(l.startedAt).toISOString(),
    last_at: new Date(l.startedAt).toISOString(),
    prompts: 0,
    replies: 0,
    model: null,
    git_branch: null,
    entrypoint: "cli",
    output_tokens: 0,
    context_tokens: 0,
    has_edits: 0,
  };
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
