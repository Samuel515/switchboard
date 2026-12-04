// Probe: why doesn't Enter submit when the browser terminal is attached?
// Usage: npx tsx scripts/enter-probe.ts <plain|replies>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import xterm from "@xterm/headless";
import { LiveManager } from "../server/live.js";
import { findClaude } from "../server/claude-bin.js";
import { inputBox } from "../server/screen.js";

const variant = process.argv[2] ?? "plain";
process.env.SB_CLAUDE_ARGS = "--model haiku --effort low";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-probe-"));
execFileSync("git", ["init", "-q"], { cwd: dir });
const m = new LiveManager(() => ({ idleMinutes: 0, maxLive: 6 }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const l = m.start({ cwd: dir });
const state = () => m.get(l.id)?.state;
const screen = () => (m as unknown as { live: Map<string, { screen: { lines(): string[] } }> }).live.get(l.id)!.screen.lines();

// "replies": a terminal that answers Claude's queries, like the browser's xterm does.
if (variant === "replies") {
  const t = new xterm.Terminal({ cols: 120, rows: 36, allowProposedApi: true });
  t.onData((d) => {
    console.log("terminal replied:", JSON.stringify(d));
    m.input(l.id, d);
  });
  m.on("data", (id: string, d: string) => id === l.id && t.write(d));
}

for (let i = 0; i < 60 && state() !== "needs-you"; i++) await sleep(500);
m.input(l.id, "\x1b[B");
await sleep(300);
m.input(l.id, "\r");
for (let i = 0; i < 60 && state() !== "idle"; i++) await sleep(500);
console.log("ready:", state());

const ESC = "\x1b";
const re = new RegExp(`${ESC}\\[[?>=<]?[\\d;]*[a-zA-Z~]|${ESC}P[^${ESC}]*${ESC}\\\\`, "g");
const seen = new Set<string>();
for (const x of m.replay(l.id).matchAll(re)) if (!/m$|[HJKCDABGX]$|\?25[hl]$|\?2026[hl]$/.test(x[0])) seen.add(JSON.stringify(x[0]));
console.log("control seqs:", [...seen].join(" "));

if (variant === "mouse") {
  // A click in the middle of the screen, SGR mouse encoding, as xterm.js sends it.
  m.input(l.id, "\x1b[<0;60;12M");
  await sleep(80);
  m.input(l.id, "\x1b[<0;60;12m");
  await sleep(500);
}
if (variant === "resize") {
  // The browser terminal fits itself to the drawer.
  m.resize(l.id, 104, 17);
  await sleep(800);
}
m.send(l.id, "Line one.\nLine two: reply OK.");
await sleep(6000);
console.log(variant, "box after 6s:", JSON.stringify(inputBox(screen())), "state:", state());
m.stop(l.id, { force: true });
await sleep(1500);
await m.stopAll();
execFileSync(findClaude()!.path, ["purge", "-y", dir]);
process.exit(0);
