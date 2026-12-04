// Live claude processes, one pty each, under the user's own login.
// Switchboard never answers Claude Code's own questions (trust, permissions, setup): those go to the user.
import pty from "node-pty";
import crypto from "node:crypto";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { findClaude } from "./claude-bin.js";
import { inputBox, Screen, type ScreenInfo, type ScreenState } from "./screen.js";
import type { Config } from "./config.js";
import { projectKey } from "./jsonl.js";

const RING = 2 * 1024 * 1024;
const COLS = 120;
const ROWS = 36;

export type LiveState = ScreenState | "exited";

export type LiveInfo = {
  id: string;
  cwd: string;
  /** Same key the index groups projects by. */
  key: string;
  pid: number;
  state: LiveState;
  mode?: string;
  question?: string;
  startedAt: number;
  lastActivity: number;
  /** Prompts waiting for the input box. */
  queued: number;
};

type Live = LiveInfo & {
  proc: pty.IPty;
  screen: Screen;
  ring: string[];
  ringSize: number;
  queue: string[];
  evalTimer?: NodeJS.Timeout;
  /** When we last pressed Enter on a prompt: the screen lags, so "idle" right after is stale. */
  typedAt: number;
  exiting?: NodeJS.Timeout;
  cols: number;
  rows: number;
};

export class LiveError extends Error {
  constructor(
    public code: "no-claude" | "cap" | "elsewhere" | "bad-cwd" | "not-live",
    message: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

/** Events: "change" (LiveInfo), "data" (id, chunk), "exit" (id). */
export class LiveManager extends EventEmitter {
  private live = new Map<string, Live>();
  private idleTimer: NodeJS.Timeout;

  constructor(private config: () => Config) {
    super();
    this.idleTimer = setInterval(() => this.reapIdle(), 30_000);
    this.idleTimer.unref();
  }

  list(): LiveInfo[] {
    return [...this.live.values()].map(info);
  }

  get(id: string): LiveInfo | undefined {
    const l = this.live.get(id);
    return l && info(l);
  }

  isLive(id: string) {
    return this.live.has(id);
  }

  /** Start a new session (no id) or resume one. Throws LiveError. */
  start(o: { cwd: string; resume?: string; force?: boolean }): LiveInfo {
    const bin = findClaude();
    if (!bin) throw new LiveError("no-claude", "Claude Code wasn't found. Install it, then restart Switchboard.");
    if (!fs.existsSync(o.cwd) || !fs.statSync(o.cwd).isDirectory()) throw new LiveError("bad-cwd", `This folder no longer exists: ${o.cwd}`);
    if (o.resume && this.live.has(o.resume)) return info(this.live.get(o.resume)!);
    const cap = this.config().maxLive;
    if (this.live.size >= cap) {
      const idle = this.list().filter((l) => l.state === "idle");
      throw new LiveError("cap", `${cap} sessions are already live. Stop one to start another.`, { idle });
    }

    const id = o.resume ?? crypto.randomUUID();
    const args = o.resume ? ["--resume", id] : ["--session-id", id];
    // Test-only extra flags, e.g. a cheaper model for the live integration test.
    if (process.env.SB_CLAUDE_ARGS) args.push(...process.env.SB_CLAUDE_ARGS.split(" ").filter(Boolean));
    const proc = pty.spawn(bin.path, args, { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: o.cwd, env: childEnv(), useConpty: true });
    const now = Date.now();
    const l: Live = {
      id,
      cwd: o.cwd,
      key: projectKey(o.cwd),
      pid: proc.pid,
      state: "starting",
      startedAt: now,
      lastActivity: now,
      queued: 0,
      proc,
      screen: new Screen(COLS, ROWS),
      ring: [],
      ringSize: 0,
      queue: [],
      typedAt: 0,
      cols: COLS,
      rows: ROWS,
    };
    this.live.set(id, l);

    proc.onData((d) => {
      l.ring.push(d);
      l.ringSize += d.length;
      while (l.ringSize > RING && l.ring.length > 1) l.ringSize -= l.ring.shift()!.length;
      l.screen.write(d);
      this.emit("data", id, d);
      // Re-read the screen once output settles.
      clearTimeout(l.evalTimer);
      l.evalTimer = setTimeout(() => this.evaluate(l), 120);
    });
    proc.onExit(() => {
      clearTimeout(l.evalTimer);
      clearTimeout(l.exiting);
      l.state = "exited";
      this.live.delete(id);
      l.screen.dispose();
      this.emit("change", info(l));
      this.emit("exit", id);
    });
    this.emit("change", info(l));
    return info(l);
  }

  private evaluate(l: Live) {
    if (!this.live.has(l.id)) return;
    const s: ScreenInfo = l.screen.read();
    const sinceTyped = Date.now() - l.typedAt;
    if (s.state === "idle" && sinceTyped < 2500) {
      clearTimeout(l.evalTimer);
      l.evalTimer = setTimeout(() => this.evaluate(l), 2600 - sinceTyped);
      return;
    }
    const changed = s.state !== l.state || s.mode !== l.mode || s.question !== l.question;
    if (s.state === "running" && l.state !== "running") l.lastActivity = Date.now();
    l.state = s.state;
    l.mode = s.mode;
    l.question = s.state === "needs-you" ? s.question : undefined;
    if (l.state === "idle" && l.queue.length) {
      this.type(l, l.queue.shift()!);
      l.queued = l.queue.length;
    }
    if (changed) this.emit("change", info(l));
  }

  /** Send a prompt. Queued until the input box shows, so it never lands in a dialog. */
  send(id: string, text: string): LiveInfo {
    const l = this.live.get(id);
    if (!l) throw new LiveError("not-live", "This session isn't live.");
    l.lastActivity = Date.now();
    if (l.state === "idle" && !l.queue.length) this.type(l, text);
    else {
      l.queue.push(text);
      l.queued = l.queue.length;
      this.emit("change", info(l));
    }
    return info(l);
  }

  private type(l: Live, text: string) {
    // Bracketed paste keeps a multi-line prompt as one message.
    l.proc.write(`\x1b[200~${text.replace(/\r\n/g, "\n")}\x1b[201~`);
    // Enter once the paste has landed. If the text is still in the input box, Enter was missed: press it again.
    // A multi-line paste shows as one line per row, so compare the first line only.
    const head = text.trim().split("\n")[0]!.slice(0, 24);
    const enter = (tries: number) =>
      setTimeout(
        () => {
          if (!this.live.has(l.id)) return;
          const box = inputBox(l.screen.lines());
          if (tries === 0 || (tries < 3 && box !== null && box.startsWith(head))) {
            l.proc.write("\r");
            l.typedAt = Date.now();
            enter(tries + 1);
          }
        },
        tries === 0 ? 400 : 1500,
      );
    enter(0);
    l.state = "running";
    l.typedAt = Date.now();
    l.lastActivity = Date.now();
    this.emit("change", info(l));
  }

  /** Raw keystrokes from the terminal view. */
  input(id: string, data: string) {
    const l = this.live.get(id);
    if (!l) return;
    l.lastActivity = Date.now();
    l.proc.write(data);
  }

  resize(id: string, cols: number, rows: number) {
    const l = this.live.get(id);
    if (!l || cols < 20 || rows < 5 || cols > 500 || rows > 200) return;
    if (cols === l.cols && rows === l.rows) return;
    l.cols = cols;
    l.rows = rows;
    try {
      l.proc.resize(cols, rows);
      l.screen.resize(cols, rows);
    } catch {}
  }

  /** Everything still in the ring buffer, for a terminal view that just opened. */
  replay(id: string): string {
    return this.live.get(id)?.ring.join("") ?? "";
  }

  size(id: string) {
    const l = this.live.get(id);
    return l ? { cols: l.cols, rows: l.rows } : undefined;
  }

  /** /exit, then kill if it hasn't gone. A session mid-turn is left alone unless forced. */
  stop(id: string, o: { force?: boolean } = {}): boolean {
    const l = this.live.get(id);
    if (!l) return false;
    if (l.state === "running" && !o.force) return false;
    if (l.exiting) return true;
    if (l.state === "idle") {
      l.proc.write("\x1b"); // clear anything typed in the input box
      setTimeout(() => this.live.has(id) && l.proc.write("/exit"), 100);
      setTimeout(() => this.live.has(id) && l.proc.write("\r"), 250);
    }
    l.exiting = setTimeout(() => kill(l), l.state === "idle" ? 8000 : 0);
    return true;
  }

  private reapIdle() {
    const mins = this.config().idleMinutes;
    if (!mins) return;
    const cutoff = Date.now() - mins * 60_000;
    for (const l of this.live.values()) if (l.state === "idle" && !l.queue.length && l.lastActivity < cutoff) this.stop(l.id);
  }

  async stopAll() {
    clearInterval(this.idleTimer);
    const ids = [...this.live.keys()];
    const done = new Promise<void>((resolve) => {
      if (!ids.length) return resolve();
      const left = new Set(ids);
      this.on("exit", (id) => {
        left.delete(id);
        if (!left.size) resolve();
      });
    });
    for (const id of ids) this.stop(id, { force: true });
    // Never wait forever on shutdown.
    await Promise.race([done, new Promise((r) => setTimeout(r, 10_000).unref())]);
    for (const l of this.live.values()) kill(l);
  }
}

function kill(l: Live) {
  try {
    l.proc.kill();
  } catch {
    // node-pty on Windows can throw "AttachConsole failed" from its helper; the process still ends.
  }
}

const info = (l: Live): LiveInfo => ({
  id: l.id,
  cwd: l.cwd,
  key: l.key,
  pid: l.pid,
  state: l.state,
  mode: l.mode,
  question: l.question,
  startedAt: l.startedAt,
  lastActivity: l.lastActivity,
  queued: l.queued,
});

/**
 * The user's environment, minus a parent Claude Code session's variables. Without this, a
 * Switchboard started from inside Claude Code would start children that act as nested sessions.
 */
export function childEnv(): Record<string, string> {
  const nested = Boolean(process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (nested && /^(CLAUDE|ANTHROPIC)/i.test(k)) continue;
    env[k] = v;
  }
  env.COLORTERM = "truecolor";
  return env;
}

/**
 * Sessions open anywhere on this machine (VS Code, desktop app, terminals), from `claude agents --json`.
 * Empty if the command isn't available.
 */
export function runningElsewhere(): Promise<{ sessionId: string; cwd: string; pid: number; status: string }[]> {
  const bin = findClaude();
  if (!bin) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(bin.path, ["agents", "--json"], { env: childEnv(), timeout: 15_000, windowsHide: true, maxBuffer: 4 << 20 }, (err, out) => {
      if (err) return resolve([]);
      try {
        const list = JSON.parse(out) as { sessionId?: string; cwd?: string; pid?: number; status?: string }[];
        resolve(list.filter((x) => x.sessionId).map((x) => ({ sessionId: x.sessionId!, cwd: x.cwd ?? "", pid: x.pid ?? 0, status: x.status ?? "" })));
      } catch {
        resolve([]);
      }
    });
  });
}
