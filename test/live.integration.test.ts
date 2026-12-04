// Drives a real claude through Switchboard. Uses your Claude account, so it only runs with SB_LIVE=1:
//   SB_LIVE=1 npx vitest run test/live.integration.test.ts
// It answers the folder trust prompt the way a user would (through the terminal input),
// and purges the scratch project's history afterwards.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import WebSocket from "ws";

const LIVE = process.env.SB_LIVE === "1";
let base = "";
let cookie = "";
let stop: () => Promise<void>;
let proj = "";
let ws: WebSocket;
const events: { type: string; [k: string]: unknown }[] = [];

const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(base + p, { method, headers: { cookie, origin: base, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

import { Screen } from "../server/screen.js";
/** What the terminal shows, rebuilt from the term events this socket received. */
async function screenOf(id: string) {
  const sc = new Screen(120, 36);
  const data = events.filter((e) => (e.type === "term-reset" || e.type === "term") && e.id === id).map((e) => String(e.data)).join("");
  await new Promise<void>((r) => sc.term.write(data, r));
  return sc.lines().filter((l) => l.trim()).join("\n");
}

/** Waits until the live state of `id` satisfies `ok`. */
function until(id: string, ok: (state: string | undefined) => boolean, ms: number) {
  return new Promise<string | undefined>((resolve, reject) => {
    const check = () => {
      const last = [...events].reverse().find((e) => e.type === "live");
      const st = (last?.list as { id: string; state: string }[] | undefined)?.find((l) => l.id === id)?.state;
      if (ok(st)) return resolve(st), true;
      return false;
    };
    if (check()) return;
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (check()) clearInterval(timer);
      else if (Date.now() - t0 > ms) {
        clearInterval(timer);
        const last = [...events].reverse().find((e) => e.type === "live");
        screenOf(id).then((scr) => reject(new Error(`timed out waiting on ${id}: ${JSON.stringify(last?.list)}\n--- screen ---\n${scr}`)));
      }
    }, 200);
  });
}

describe.skipIf(!LIVE)("live session (real claude)", () => {
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-live-"));
    process.env.SWITCHBOARD_HOME = path.join(dir, "home");
    process.env.SB_CLAUDE_ARGS = "--model haiku --effort low";
    // Idle shutdown after ~3 s, so the test can see it happen.
    fs.mkdirSync(process.env.SWITCHBOARD_HOME, { recursive: true });
    fs.writeFileSync(path.join(process.env.SWITCHBOARD_HOME, "config.json"), JSON.stringify({ idleMinutes: 0.05 }));
    proj = path.join(dir, "proj");
    fs.mkdirSync(proj);
    execFileSync("git", ["init", "-q"], { cwd: proj });
    fs.writeFileSync(path.join(proj, "note.txt"), "The word is LIME-3.\n");
    const { start } = await import("../server/index.js");
    const s = await start({ port: 0 });
    stop = s.stop;
    base = `http://127.0.0.1:${s.port}`;
    cookie = `sb_token=${new URL(s.url).searchParams.get("t")}`;
    ws = new WebSocket(base.replace("http", "ws") + "/ws", { headers: { cookie, origin: base } });
    ws.on("message", (d) => events.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on("open", r));
  }, 30_000);

  afterAll(async () => {
    ws?.close();
    await stop?.();
    // Leave no trace in the user's Claude Code history.
    const bin = (await import("../server/claude-bin.js")).findClaude();
    if (bin && proj) {
      try {
        execFileSync(bin.path, ["purge", "-y", proj], { timeout: 30_000 });
      } catch {}
    }
  }, 60_000);

  it("starts, asks for trust, takes a prompt, answers, and stops", async () => {
    const r = await api("POST", "/api/sessions/new", { cwd: proj });
    expect(r.status).toBe(200);
    const id = r.body.id as string;
    ws.send(JSON.stringify({ type: "attach", id }));

    // New folder: Claude Code asks whether to trust it. The user answers in the terminal.
    await until(id, (s) => s === "needs-you" || s === "idle", 60_000);
    ws.send(JSON.stringify({ type: "attach", id }));
    const st = await until(id, (s) => s === "needs-you" || s === "idle", 1000);
    if (st === "needs-you") {
      ws.send(JSON.stringify({ type: "input", id, data: "\x1b[B" }));
      await new Promise((r) => setTimeout(r, 400));
      ws.send(JSON.stringify({ type: "input", id, data: "\r" }));
    }
    await until(id, (s) => s === "idle", 60_000);
    expect(events.some((e) => e.type === "term-reset" && e.id === id)).toBe(true);

    // A multi-line prompt arrives as one message.
    const sent = await api("POST", `/api/sessions/${id}/send`, { text: "Line one: read note.txt.\nLine two: reply with the word only." });
    expect(sent.status).toBe(200);
    await until(id, (s) => s === "running", 15_000);
    await until(id, (s) => s === "idle", 120_000);

    // The transcript is indexed and readable through the API.
    let page: { status: number; body: { turns: { kind: string; text?: string; parts?: { t: string; text?: string }[] }[] } } = { status: 0, body: { turns: [] } };
    for (let i = 0; i < 20; i++) {
      page = await api("GET", `/api/sessions/${id}`);
      if (page.body.turns?.some((t) => t.kind === "assistant" && t.parts?.some((p) => p.text?.includes("LIME-3")))) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const user = page.body.turns.find((t) => t.kind === "user");
    expect(user?.text).toBe("Line one: read note.txt.\nLine two: reply with the word only.");
    expect(JSON.stringify(page.body.turns)).toContain("LIME-3");

    const stopped = await api("POST", `/api/sessions/${id}/stop`, {});
    expect(stopped.status).toBe(200);
    await until(id, (s) => s === undefined, 20_000);

    // Resuming a transcript written seconds ago warns that it may be open elsewhere.
    for (let i = 0; i < 20 && (await api("GET", `/api/sessions/${id}`)).status !== 200; i++) await new Promise((r) => setTimeout(r, 300));
    const warned = await api("POST", `/api/sessions/${id}/resume`, {});
    expect(warned.status).toBe(409);
    expect(warned.body.code).toBe("elsewhere");

    // The user chooses to continue: same session, same transcript, earlier context kept.
    const resumed = await api("POST", `/api/sessions/${id}/send`, { text: "What was the word? Reply with it only.", force: true });
    expect(resumed.status).toBe(200);
    expect(resumed.body.id).toBe(id);
    ws.send(JSON.stringify({ type: "attach", id }));
    const st2 = await until(id, (s) => s === "needs-you" || s === "running" || s === "idle", 60_000);
    if (st2 === "needs-you") throw new Error("unexpected question on resume:\n" + (await screenOf(id)));
    await until(id, (s) => s === "running", 60_000);
    await until(id, (s) => s === "idle", 120_000);
    let words = 0;
    for (let i = 0; i < 20 && words < 2; i++) {
      const p = await api("GET", `/api/sessions/${id}`);
      words = (JSON.stringify(p.body.turns).match(/LIME-3/g) ?? []).length;
      if (words < 2) await new Promise((r) => setTimeout(r, 500));
    }
    expect(words).toBeGreaterThanOrEqual(2);

    // Idle shutdown ends it on its own (checked every 30 s).
    await until(id, (s) => s === undefined, 45_000);
  }, 300_000);
});
