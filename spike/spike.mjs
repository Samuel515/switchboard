// M0 spike: drives the real interactive claude CLI in a pty and records what happens.
// Throwaway. Usage: node spike.mjs <claude.exe> <workdir> <outdir>
import pty from "node-pty";
import http from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

process.on("uncaughtException", (e) => note("uncaught", String(e)));
const [claude, work, out] = process.argv.slice(2);
const log = [];
const note = (k, v) => {
  const line = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
  log.push(line);
  console.log(line);
};
const t0 = Date.now();
setTimeout(() => {
  note("HARD TIMEOUT", "giving up");
  finish();
}, 420_000).unref();

// ---------- workspace ----------
const proj = path.join(work, "proj a");
const extra = path.join(work, "extra dir");
fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
fs.mkdirSync(path.join(proj, "notes dir"), { recursive: true });
fs.mkdirSync(extra, { recursive: true });
// Own repo, so trusting it doesn't reach a parent repository.
execFileSync("git", ["init", "-q"], { cwd: proj });
fs.writeFileSync(path.join(proj, "notes dir", "code word.txt"), "The hidden word is PINEAPPLE-42.\n");
fs.writeFileSync(path.join(extra, "extra.txt"), "The extra word is KIWI-9.\n");
const marker = path.join(work, "project-hook-marker.txt");
fs.rmSync(marker, { force: true });
// Project-level command hook, to see whether it still runs next to --settings hooks.
fs.writeFileSync(
  path.join(proj, ".claude", "settings.json"),
  JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `node "${path.join(work, "marker.cjs").replace(/\\/g, "/")}"` }] }] } }, null, 2),
);
fs.writeFileSync(path.join(work, "marker.cjs"), `require("fs").appendFileSync(${JSON.stringify(marker)}, "stop\\n");`);

// ---------- hook receiver ----------
const token = randomUUID();
const hookLog = [];
let holdPermission = 5000;
let waiters = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    let j = {};
    try {
      j = JSON.parse(body);
    } catch {}
    const auth = req.headers["authorization"] === `Bearer ${token}`;
    const ev = j.hook_event_name;
    hookLog.push({ at: Date.now() - t0, ev, auth, keys: Object.keys(j), source: j.source, tool: j.tool_name, notif: j.message, session: j.session_id, transcript: j.transcript_path, cwd: j.cwd });
    note("hook", `${ev} auth=${auth} tool=${j.tool_name ?? ""} source=${j.source ?? ""} msg=${j.message ?? ""}`);
    waiters = waiters.filter((w) => !w(ev, j));
    if (ev === "PermissionRequest") {
      const screenDuring = () => note("screen while hook held", tailView(screen, 900));
      setTimeout(screenDuring, holdPermission - 1500);
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }));
        note("permission", "answered allow");
      }, holdPermission);
      req.on("close", () => note("permission request connection", "closed"));
      return;
    }
    res.writeHead(200);
    res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/hooks`;
const httpHook = (extra = {}) => ({ type: "http", url, headers: { Authorization: "Bearer $SB_TOKEN" }, allowedEnvVars: ["SB_TOKEN"], ...extra });
const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SessionEnd"];
const hooks = Object.fromEntries(events.map((e) => [e, [{ hooks: [httpHook()] }]]));
hooks.PermissionRequest = [{ hooks: [httpHook({ timeout: 30 })] }];
const settingsPath = path.join(work, "sb-settings.json");
fs.writeFileSync(settingsPath, JSON.stringify({ hooks }, null, 2));

// ---------- pty ----------
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC)/i.test(k)));
env.SB_TOKEN = token;
const strip = (s) => s.replace(/\x1b\[(\d*)C/g, (_, n) => " ".repeat(+n || 1)).replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/\x1b[=>()][0-9A-B]?/g, "");
const tail = (s, n) => strip(s).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").slice(-n);
let screen = "";
let p = null;
// Real screen state: Claude Code positions text with cursor moves, so raw output isn't readable.
const { Terminal } = (await import("@xterm/headless")).default;
let term = null;
const view = () => {
  if (!term) return "";
  const b = term.buffer.active;
  const lines = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  return lines.filter((l) => l.trim()).join("\n");
};
const tailView = (_s, n) => view().slice(-n);

function spawn(args, cwd) {
  screen = "";
  term = new Terminal({ cols: 120, rows: 40, allowProposedApi: true, scrollback: 2000 });
  note("spawn", args.join(" "));
  p = pty.spawn(claude, args, { name: "xterm-256color", cols: 120, rows: 40, cwd, env });
  p.onData((d) => ((screen += d), term.write(d)));
  return new Promise((resolve) => p.onExit((e) => (note("exit", e), resolve(e))));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitScreen(re, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (re.test(view())) return true;
    await sleep(250);
  }
  return false;
}
// Trust prompt: the default is "No, exit", so move to "Yes" first.
async function acceptTrust() {
  if (!(await waitScreen(/Yes,\s*I\s*trust/i, 15000))) return note("trust dialog", "none");
  note("trust dialog", tailView(screen, 300));
  await sleep(400);
  p.write("\x1b[B");
  await sleep(300);
  note("trust selection", tailView(screen, 160));
  p.write("\r");
}
// Other startup questions (Chrome, --add-dir trust). Logged, then answered.
async function clearDialogs() {
  for (let i = 0; i < 4; i++) {
    await waitIdle(15000);
    const v = view();
    if (!/Enter to confirm/.test(v.slice(-600))) return;
    note("startup dialog", v.slice(-500));
    if (/Yes, add it/.test(v)) p.write("\x1b[B");
    await sleep(300);
    p.write("\r");
    await sleep(1500);
  }
}
// Idle once the screen stops changing for 3s.
async function waitIdle(ms = 30000) {
  const end = Date.now() + ms;
  let last = screen.length;
  let stable = 0;
  while (Date.now() < end) {
    await sleep(500);
    stable = screen.length === last ? stable + 500 : 0;
    last = screen.length;
    if (stable >= 3000) return true;
  }
  return false;
}
const waitHook = (name, ms) =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    waiters.push((ev) => (ev === name ? (clearTimeout(t), resolve(true), true) : false));
  });
const paste = async (text) => {
  p.write(`\x1b[200~${text}\x1b[201~`);
  await sleep(400);
  note("screen after paste", tailView(screen, 500));
  p.write("\r");
};
const findTranscript = (id) => {
  const root = path.join(os.homedir(), ".claude", "projects");
  for (const d of fs.readdirSync(root)) {
    const f = path.join(root, d, `${id}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
};

// ---------- session A ----------
const id = randomUUID();
const codeword = "MANGO-7";
const exitedA = spawn(
  ["--session-id", id, "--settings", settingsPath, "--append-system-prompt", `If the user asks for the codeword, the codeword is ${codeword}.`, "--model", "haiku", "--effort", "low", "--permission-mode", "default"],
  proj,
);
const filePoll = setInterval(() => {
  const f = findTranscript(id);
  if (f) {
    note("transcript file appeared", f);
    clearInterval(filePoll);
  }
}, 200);

await acceptTrust();
await clearDialogs();
const ready = await waitIdle();
note("ready", ready);
note("screen at ready", tailView(screen, 600));
await sleep(1500);

await paste(`First line: what is the codeword?\nSecond line: read @"${path.join(proj, "notes dir", "code word.txt")}" and tell me the hidden word.\nThird line: answer both in one short line.`);
note("turn1 stop", await waitHook("Stop", 90000));
await sleep(1000);

let agents = "";
try {
  agents = execFileSync(claude, ["agents", "--json"], { env, encoding: "utf8", timeout: 20000 });
} catch (e) {
  agents = "ERR " + (e.stdout || e.message);
}
note("claude agents --json", agents.slice(0, 1500));

await paste("Use the Bash tool to run exactly: mkdir sb-perm-dir");
note("turn2 stop", await waitHook("Stop", 90000));
await sleep(800);
note("screen after turn2", tailView(screen, 800));

p.write("/exit");
await sleep(300);
p.write("\r");
await Promise.race([exitedA, sleep(15000)]);
try {
  p.kill();
} catch {}

const fileA = findTranscript(id);
const sizeA = fileA ? fs.statSync(fileA).size : 0;
note("A transcript", { fileA, sizeA });

// ---------- session B: resume + add-dir ----------
holdPermission = 1000;
const exitedB = spawn(["--resume", id, "--settings", settingsPath, "--add-dir", extra, "--model", "haiku", "--effort", "low", "--permission-mode", "default"], proj);
await acceptTrust();
await clearDialogs();
await waitIdle();
note("screen at B ready", tailView(screen, 400));
await paste(`Read ${path.join(extra, "extra.txt")} and reply with the extra word only.`);
note("turnB stop", await waitHook("Stop", 90000));
await sleep(800);
p.write("/exit");
await sleep(300);
p.write("\r");
await Promise.race([exitedB, sleep(15000)]);
try {
  p.kill();
} catch {}
const fileB = findTranscript(id);
note("B transcript", { fileB, size: fileB ? fs.statSync(fileB).size : 0, grew: fileB ? fs.statSync(fileB).size > sizeA : false });
finish();

function finish() {
  try {
    p?.kill();
  } catch {}
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "log.txt"), log.join("\n"));
  fs.writeFileSync(path.join(out, "hooks.json"), JSON.stringify(hookLog, null, 2));
  fs.writeFileSync(path.join(out, "marker.txt"), fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "(no marker)");
  fs.writeFileSync(path.join(out, "session-id.txt"), id);
  server.close();
  setTimeout(() => process.exit(0), 300);
}
