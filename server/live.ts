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
import type { PendingPermission } from "./hooks.js";

const RING = 2 * 1024 * 1024;
/** Marks a queued slash command, which is typed instead of pasted. */
const CMD = "\u0001cmd:";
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
  /** A permission request held for the user to answer in the browser. */
  permission?: PendingPermission;
  /** Claude Code's latest notification text, e.g. "Claude needs your permission to use Bash". */
  notice?: string;
  /** Set by StopFailure: the turn ended on an API error. */
  error?: string;
  /** Memory of the claude process, in MB (sampled every 15 s). */
  rss?: number;
  /** Project group this session belongs to. */
  group?: string;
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
  /** Turn state reported by hooks; more reliable than the screen once known. */
  turn?: "running" | "done";
  lastHook: number;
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

export type LiveOptions = {
  /** Settings file with Switchboard's hooks, passed as --settings. */
  settingsFile?: () => string | undefined;
  /** Extra environment for every claude, e.g. the hook token. */
  env?: Record<string, string>;
  permissionOf?: (id: string) => PendingPermission | undefined;
  groupOf?: (id: string) => string | undefined;
};

/** Events: "change" (LiveInfo), "data" (id, chunk), "exit" (id), "turn-done" (LiveInfo). */
export class LiveManager extends EventEmitter {
  private live = new Map<string, Live>();
  private idleTimer: NodeJS.Timeout;

  constructor(
    private config: () => Config,
    private opts: LiveOptions = {},
  ) {
    super();
    this.idleTimer = setInterval(() => this.reapIdle(), 30_000);
    this.memTimer = setInterval(() => this.sampleMemory(), 15_000);
    this.memTimer.unref();
    this.idleTimer.unref();
  }

  list(): LiveInfo[] {
    return [...this.live.values()].map((l) => this.info(l));
  }

  get(id: string): LiveInfo | undefined {
    const l = this.live.get(id);
    return l && this.info(l);
  }

  isLive(id: string) {
    return this.live.has(id);
  }

  /** Start a new session (no id) or resume one. Throws LiveError. */
  start(o: { cwd: string; resume?: string; force?: boolean; addDirs?: string[]; appendSystemPrompt?: string }): LiveInfo {
    const bin = findClaude();
    if (!bin) throw new LiveError("no-claude", "Claude Code wasn't found. Install it, then restart Switchboard.");
    if (!fs.existsSync(o.cwd) || !fs.statSync(o.cwd).isDirectory()) throw new LiveError("bad-cwd", `This folder no longer exists: ${o.cwd}`);
    if (o.resume && this.live.has(o.resume)) return this.info(this.live.get(o.resume)!);
    const cap = this.config().maxLive;
    if (this.live.size >= cap) {
      const idle = this.list().filter((l) => l.state === "idle");
      throw new LiveError("cap", `${cap} sessions are already live. Stop one to start another.`, { idle });
    }

    const id = o.resume ?? crypto.randomUUID();
    const args = o.resume ? ["--resume", id] : ["--session-id", id];
    for (const d of o.addDirs ?? []) if (fs.existsSync(d)) args.push("--add-dir", d);
    if (o.appendSystemPrompt) args.push("--append-system-prompt", o.appendSystemPrompt);
    const settings = this.opts.settingsFile?.();
    if (settings) args.push("--settings", settings);
    // Test-only extra flags, e.g. a cheaper model for the live integration test.
    if (process.env.SB_CLAUDE_ARGS) args.push(...process.env.SB_CLAUDE_ARGS.split(" ").filter(Boolean));
    const proc = pty.spawn(bin.path, args, { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: o.cwd, env: { ...childEnv(), ...this.opts.env }, useConpty: true });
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
      lastHook: 0,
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
      this.emit("change", this.info(l));
      this.emit("exit", id);
    });
    this.emit("change", this.info(l));
    return this.info(l);
  }

  private evaluate(l: Live) {
    if (!this.live.has(l.id)) return;
    const s: ScreenInfo = l.screen.read();
    const sinceTyped = Date.now() - l.typedAt;
    if (s.state === "idle" && sinceTyped < 2500 && l.turn !== "done") {
      clearTimeout(l.evalTimer);
      l.evalTimer = setTimeout(() => this.evaluate(l), 2600 - sinceTyped);
      return;
    }
    // Hooks say whether a turn is running. The screen still decides "needs you" (questions in
    // the terminal), and wins if hooks have gone quiet, e.g. after Esc interrupts a turn.
    if (s.state !== "needs-you") {
      if (l.turn === "running" && (s.state !== "idle" || Date.now() - l.lastHook < 8000)) s.state = "running";
      else if (l.turn === "done" && s.state !== "starting") s.state = "idle";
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
    if (changed) this.emit("change", this.info(l));
  }

  private info(l: Live): LiveInfo {
    return {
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
      permission: this.opts.permissionOf?.(l.id),
      notice: l.notice,
      error: l.error,
      group: this.opts.groupOf?.(l.id),
      rss: this.rss.get(l.pid),
    };
  }

  /** A hook event from one of our sessions. */
  hook(id: string, event: string, payload: Record<string, unknown>) {
    const l = this.live.get(id);
    if (!l) return;
    l.lastHook = Date.now();
    if (event === "UserPromptSubmit") {
      l.turn = "running";
      l.notice = undefined;
      l.error = undefined;
      l.lastActivity = Date.now();
    } else if (event === "PreToolUse" || event === "PostToolUse" || event === "PostToolUseFailure") l.turn = "running";
    else if (event === "Stop" || event === "StopFailure") {
      l.turn = "done";
      l.lastActivity = Date.now();
      if (event === "StopFailure") l.error = String(payload.error ?? payload.message ?? "The turn ended on an API error.");
    } else if (event === "Notification") l.notice = typeof payload.message === "string" ? payload.message : undefined;
    this.evaluate(l);
    if (event === "Stop" || event === "StopFailure") this.emit("turn-done", this.info(l));
    else this.emit("change", this.info(l));
  }

  /** Something outside the screen changed, e.g. a permission card appeared or went. */
  touch(id: string) {
    const l = this.live.get(id);
    if (l) this.emit("change", this.info(l));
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
      this.emit("change", this.info(l));
    }
    return this.info(l);
  }

  /**
   * A Claude Code slash command such as "/compact keep the API decisions". Typed, not pasted,
   * so Claude Code reads it as a command. Waits for the input box like a prompt.
   */
  command(id: string, text: string): LiveInfo {
    const l = this.live.get(id);
    if (!l) throw new LiveError("not-live", "This session isn't live.");
    if (!/^\/[a-z][\w-]*( [^\r\n]*)?$/i.test(text)) throw new LiveError("not-live", "That isn't a slash command.");
    return this.send(id, CMD + text);
  }

  private type(l: Live, text: string) {
    if (text.startsWith(CMD)) {
      l.proc.write(text.slice(CMD.length));
      setTimeout(() => this.live.has(l.id) && l.proc.write("\r"), 300);
      l.state = "running";
      l.typedAt = Date.now();
      l.lastActivity = Date.now();
      this.emit("change", this.info(l));
      return;
    }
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
    this.emit("change", this.info(l));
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

  private rss = new Map<number, number>();
  private memTimer: NodeJS.Timeout;

  /** Memory of each live claude, for the footer. One process listing per sample, only while something is live. */
  private sampleMemory() {
    if (!this.live.size) return;
    const pids = new Set([...this.live.values()].map((l) => l.pid));
    const done = (map: Map<number, number>) => {
      this.rss = map;
      for (const l of this.live.values()) this.emit("change", this.info(l));
    };
    if (process.platform === "win32") {
      execFile("tasklist", ["/FO", "CSV", "/NH"], { windowsHide: true, maxBuffer: 8 << 20 }, (err, out) => {
        if (err) return;
        const map = new Map<number, number>();
        for (const line of out.split(/\r?\n/)) {
          const cols = line.match(/"([^"]*)"/g)?.map((c) => c.slice(1, -1));
          const pid = Number(cols?.[1]);
          if (cols && pids.has(pid)) map.set(pid, Math.round(Number(cols[4]!.replace(/[^\d]/g, "")) / 1024));
        }
        done(map);
      });
    } else {
      execFile("ps", ["-o", "pid=,rss=", "-p", [...pids].join(",")], (err, out) => {
        if (err) return;
        const map = new Map<number, number>();
        for (const line of out.trim().split("\n")) {
          const [pid, kb] = line.trim().split(/\s+/).map(Number);
          if (pid && kb) map.set(pid, Math.round(kb / 1024));
        }
        done(map);
      });
    }
  }

  async stopAll() {
    clearInterval(this.idleTimer);
    clearInterval(this.memTimer);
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

/**
 * The user's environment, minus a parent Claude Code session's variables. Without this, a
 * Switchboard started from inside Claude Code would start children that act as nested sessions.
 */
export function childEnv(): Record<string, string> {
  const nested = Boolean(process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    // CLAUDE_CONFIG_DIR picks the account and must match the folder Switchboard reads.
    if (nested && /^(CLAUDE|ANTHROPIC)/i.test(k) && k.toUpperCase() !== "CLAUDE_CONFIG_DIR") continue;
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
