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
    process.env.SB_CLAUDE_ARGS = "--model haiku --effort low --permission-mode default";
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

  it("holds permission requests for the browser: allow, deny, and terminal first", async () => {
    const r = await api("POST", "/api/sessions/new", { cwd: proj });
    const id = r.body.id as string;
    ws.send(JSON.stringify({ type: "attach", id }));
    await until(id, (s) => s === "idle" || s === "needs-you", 60_000);
    const liveOf = () => ([...events].reverse().find((e) => e.type === "live")?.list as { id: string; permission?: { reqId: string; tool: string; summary: string } }[]).find((l) => l.id === id);
    const card = async () => {
      for (let i = 0; i < 120; i++) {
        const p = liveOf()?.permission;
        if (p) return p;
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error("no permission card\n" + (await screenOf(id)));
    };
    const turnsDone = () => events.filter((e) => e.type === "turn-done" && e.id === id).length;

    // Allow from the card.
    await api("POST", `/api/sessions/${id}/send`, { text: "Use the Bash tool to run exactly: mkdir allowed-dir" });
    const p1 = await card();
    expect(p1.tool).toBe("Bash");
    expect(p1.summary).toBe("mkdir allowed-dir");
    expect((await api("POST", `/api/sessions/${id}/permission`, { reqId: p1.reqId, decision: "allow" })).status).toBe(200);
    const done1 = turnsDone();
    await until(id, (s) => s === "idle", 120_000);
    for (let i = 0; i < 40 && turnsDone() === done1; i++) await new Promise((r) => setTimeout(r, 250));
    expect(turnsDone()).toBeGreaterThan(done1 - 1);
    expect(fs.existsSync(path.join(proj, "allowed-dir"))).toBe(true);
    expect(liveOf()?.permission).toBeUndefined();

    // Deny from the card.
    await api("POST", `/api/sessions/${id}/send`, { text: "Use the Bash tool to run exactly: mkdir denied-dir. If it is denied, reply DENIED and stop." });
    const p2 = await card();
    expect((await api("POST", `/api/sessions/${id}/permission`, { reqId: p2.reqId, decision: "deny" })).status).toBe(200);
    await until(id, (s) => s === "idle", 120_000);
    expect(fs.existsSync(path.join(proj, "denied-dir"))).toBe(false);

    // The user answers in the terminal first: the card goes, and a late click is refused.
    await api("POST", `/api/sessions/${id}/send`, { text: "Use the Bash tool to run exactly: mkdir terminal-dir. If it is denied, reply DENIED and stop." });
    const p3 = await card();
    ws.send(JSON.stringify({ type: "input", id, data: "\x1b" }));
    for (let i = 0; i < 40 && liveOf()?.permission; i++) await new Promise((r) => setTimeout(r, 250));
    expect(liveOf()?.permission).toBeUndefined();
    expect((await api("POST", `/api/sessions/${id}/permission`, { reqId: p3.reqId, decision: "allow" })).status).toBe(410);
    expect(fs.existsSync(path.join(proj, "terminal-dir"))).toBe(false);

    await api("POST", `/api/sessions/${id}/stop`, { force: true });
    await until(id, (s) => s === undefined, 20_000);
  }, 400_000);
  it("routes @alias to a project, reuses its live session, and runs a group across two folders", async () => {
    const answer = async (id: string) => {
      // Trust questions for new folders: the user answers "yes" in the terminal.
      for (let i = 0; i < 3; i++) {
        const st = await until(id, (s) => s === "needs-you" || s === "idle", 60_000);
        if (st === "idle") return;
        ws.send(JSON.stringify({ type: "input", id, data: "\x1b[B" }));
        await new Promise((r) => setTimeout(r, 400));
        ws.send(JSON.stringify({ type: "input", id, data: "\r" }));
        await new Promise((r) => setTimeout(r, 1500));
      }
    };
    const extra = path.join(path.dirname(proj), "extra");
    fs.mkdirSync(extra, { recursive: true });
    fs.writeFileSync(path.join(extra, "extra.txt"), "The extra word is FIG-5.\n");

    const added = await api("POST", "/api/projects/add", { path: proj });
    expect(added.status).toBe(200);
    expect((await api("POST", "/api/projects/meta", { key: added.body.key, alias: "lab" })).status).toBe(200);

    // First @lab message: nothing recent in this project from this test file's point of view, so it may resume
    // the session the earlier test left; either way it lands in a lab session.
    const r1 = await api("POST", "/api/route", { text: "@lab Reply with the word READY only.", force: true });
    expect(r1.status).toBe(200);
    const id = r1.body.id as string;
    ws.send(JSON.stringify({ type: "attach", id }));
    await answer(id);
    await until(id, (s) => s === "idle", 120_000);

    // Second @lab message goes to the same live session.
    const r2 = await api("POST", "/api/route", { text: "@lab Reply with the word AGAIN only." });
    expect(r2.body).toMatchObject({ id, action: "live" });
    await until(id, (s) => s === "running", 15_000);
    await until(id, (s) => s === "idle", 120_000);
    await api("POST", `/api/sessions/${id}/stop`, { force: true });
    await until(id, (s) => s === undefined, 20_000);

    // A group: starts in proj, with extra added.
    const g = await api("POST", "/api/groups", { name: "Lab + extra", alias: "both", primary: proj, dirs: [extra] });
    expect(g.status).toBe(200);
    const r3 = await api("POST", "/api/route", { text: `@both Read ${path.join(extra, "extra.txt")} and reply with the extra word only.` });
    expect(r3.body.action).toBe("new");
    const gid = r3.body.id as string;
    ws.send(JSON.stringify({ type: "attach", id: gid }));
    await answer(gid);
    await until(gid, (s) => s === "running" || s === "idle", 60_000);
    await until(gid, (s) => s === "idle", 120_000);
    let text = "";
    for (let i = 0; i < 20 && !text.includes("FIG-5"); i++) {
      text = JSON.stringify((await api("GET", `/api/sessions/${gid}`)).body.turns ?? []);
      if (!text.includes("FIG-5")) await new Promise((r) => setTimeout(r, 500));
    }
    expect(text).toContain("FIG-5");
    // Listed under the group, not the primary folder.
    const inGroup = await api("GET", `/api/sessions?group=${g.body.id}`);
    expect(inGroup.body.map((s: { id: string }) => s.id)).toContain(gid);
    const inProject = await api("GET", `/api/sessions?project=${encodeURIComponent(added.body.key)}`);
    expect(inProject.body.map((s: { id: string }) => s.id)).not.toContain(gid);

    await api("POST", `/api/sessions/${gid}/stop`, { force: true });
    await until(gid, (s) => s === undefined, 20_000);
  }, 400_000);

  it("adds 'ask, don't guess' to new sessions and runs /compact", async () => {
    const r = await api("POST", "/api/sessions/new", { cwd: proj });
    const id = r.body.id as string;
    ws.send(JSON.stringify({ type: "attach", id }));
    await until(id, (s) => s === "idle" || s === "needs-you", 60_000);

    // The instruction is in the system prompt, so Claude can say what it was told.
    await api("POST", `/api/sessions/${id}/send`, {
      text: "Do your instructions say to ask clarifying questions when a request is ambiguous? Reply YES or NO only.",
    });
    await until(id, (s) => s === "running", 15_000);
    await until(id, (s) => s === "idle", 120_000);
    let reply = "";
    for (let i = 0; i < 20 && !/YES|NO/.test(reply); i++) {
      const turns = (await api("GET", `/api/sessions/${id}`)).body.turns as { kind: string; parts?: { t: string; text?: string }[] }[];
      reply = turns.filter((t) => t.kind === "assistant").flatMap((t) => t.parts ?? []).map((p) => p.text ?? "").join(" ");
      if (!/YES|NO/.test(reply)) await new Promise((r) => setTimeout(r, 500));
    }
    expect(reply).toMatch(/YES/);

    // /compact is typed as a command, not pasted as a prompt.
    const c = await api("POST", `/api/sessions/${id}/command`, { command: "/compact keep the yes/no answer" });
    expect(c.status).toBe(200);
    await until(id, (s) => s === "running", 15_000);
    await until(id, (s) => s === "idle", 180_000);
    let compacted = false;
    for (let i = 0; i < 20 && !compacted; i++) {
      const turns = (await api("GET", `/api/sessions/${id}`)).body.turns as { kind: string; text?: string; command?: { name: string } }[];
      compacted = turns.some((t) => (t.kind === "event" && /compacted/i.test(t.text ?? "")) || t.command?.name === "/compact");
      if (!compacted) await new Promise((r) => setTimeout(r, 500));
    }
    expect(compacted).toBe(true);
    expect((await api("POST", `/api/sessions/${id}/command`, { command: "/exit" })).status).toBe(400);

    await api("POST", `/api/sessions/${id}/stop`, { force: true });
    await until(id, (s) => s === undefined, 20_000);
  }, 400_000);
});
