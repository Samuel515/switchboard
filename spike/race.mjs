// M0 spike: (1) user answers "No" in the terminal while the permission hook is held, then the hook says allow.
// (2) Resume a VS Code session with --fork-session and exit without prompting.
// Usage: node race.mjs <claude.exe> <workdir> <vscode-session-id> <vscode-session-cwd>
import pty from "node-pty";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import xterm from "@xterm/headless";

process.on("uncaughtException", (e) => note("uncaught", String(e)));
const [claude, work, forkId, forkCwd] = process.argv.slice(2);
const t0 = Date.now();
const note = (k, v) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
setTimeout(() => (note("HARD TIMEOUT", ""), process.exit(1)), 300_000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/i.test(k)));
let p, term;
const view = () => {
  const b = term.buffer.active;
  const out = [];
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
  return out.filter((l) => l.trim()).join("\n");
};
function spawn(args, cwd) {
  term = new xterm.Terminal({ cols: 120, rows: 40, allowProposedApi: true, scrollback: 3000 });
  p = pty.spawn(claude, args, { name: "xterm-256color", cols: 120, rows: 40, cwd, env });
  p.onData((d) => term.write(d));
  return new Promise((r) => p.onExit((e) => (note("exit", e), r(e))));
}
async function until(re, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (re.test(view())) return true;
    await sleep(300);
  }
  return false;
}

// ---------- 1: race ----------
const proj = path.join(work, "race");
fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: proj });
let hookState = "none";
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const j = JSON.parse(body || "{}");
    note("hook", j.hook_event_name + " " + (j.tool_name ?? ""));
    if (j.hook_event_name !== "PermissionRequest") return res.end();
    hookState = "held";
    res.on("close", () => note("hook response closed", { ended: res.writableEnded }));
    setTimeout(() => {
      if (res.destroyed) return note("hook", "connection already gone, can't answer");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }));
      note("hook", "answered allow (late)");
    }, 5000);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const settings = path.join(work, "race-settings.json");
fs.writeFileSync(settings, JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [{ type: "http", url: `http://127.0.0.1:${server.address().port}/`, timeout: 30 }] }] } }));

let exited = spawn(["--settings", settings, "--model", "haiku", "--effort", "low", "--permission-mode", "default"], proj);
if (await until(/Yes, I trust this folder/, 15000)) {
  p.write("\x1b[B");
  await sleep(300);
  p.write("\r");
}
await until(/\? for shortcuts/, 30000);
await sleep(1000);
p.write("\x1b[200~Use the Bash tool to run exactly: mkdir race-dir\x1b[201~");
await sleep(300);
p.write("\r");
await until(/Do you want to proceed/, 60000);
await sleep(1500);
note("terminal answer", "pressing 4 (No)");
p.write("4");
await sleep(5000);
note("screen", view().slice(-700));
note("race-dir exists", fs.existsSync(path.join(proj, "race-dir")));
p.write("/exit");
await sleep(300);
p.write("\r");
await Promise.race([exited, sleep(10000)]);
try {
  p.kill();
} catch {}
server.close();

// ---------- 2: fork-resume a VS Code session ----------
const root = path.join(process.env.USERPROFILE, ".claude", "projects");
const orig = fs.readdirSync(root).map((d) => path.join(root, d, forkId + ".jsonl")).find((f) => fs.existsSync(f));
const before = fs.statSync(orig);
note("vscode session", { orig, size: before.size, mtime: before.mtime });
exited = spawn(["--resume", forkId, "--fork-session", "--model", "haiku"], forkCwd);
await sleep(12000);
const v = view();
if (/Enter to confirm|Esc to cancel/.test(v.slice(-500))) note("dialog in real project, not answering", v.slice(-600));
else note("fork screen", v.slice(-1200));
p.write("\x1b");
await sleep(500);
p.write("/exit");
await sleep(300);
p.write("\r");
await Promise.race([exited, sleep(10000)]);
try {
  p.kill();
} catch {}
const after = fs.statSync(orig);
note("original unchanged", { size: after.size === before.size, mtime: +after.mtime === +before.mtime });
process.exit(0);
