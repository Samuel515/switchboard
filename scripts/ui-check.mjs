// Drives the built UI in Edge against a real claude, in a scratch folder.
// Usage: node scripts/ui-check.mjs <outdir>   (uses your Claude account; Haiku via SB_CLAUDE_ARGS)
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const out = process.argv[2] ?? ".";
fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-ui-"));
process.env.SWITCHBOARD_HOME = path.join(dir, "home");
process.env.SB_CLAUDE_ARGS = "--model haiku --effort low --permission-mode default";
const proj = path.join(dir, "ui proj");
fs.mkdirSync(proj);
execFileSync("git", ["init", "-q"], { cwd: proj });
fs.writeFileSync(path.join(proj, "README.md"), "# Demo\n\nThe secret is PLUM-8.\n");

const { start } = await import("../dist/server/index.js");
const { findClaude } = await import("../dist/server/claude-bin.js");
const s = await start({ port: 0 });
const base = `http://127.0.0.1:${s.port}`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch({ channel: "msedge" });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.grantPermissions(["notifications"], { origin: base });
// Record notifications instead of showing them; pretend the tab is in the background.
await context.addInitScript(() => {
  window.__notes = [];
  window.Notification = class {
    static permission = "granted";
    static requestPermission = async () => "granted";
    constructor(title, o) {
      window.__notes.push(title + " | " + (o?.body ?? ""));
    }
    close() {}
  };
  Document.prototype.hasFocus = () => false;
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const shot = (n) => page.screenshot({ path: path.join(out, n + ".png") });

try {
  await page.goto(s.url);
  await page.waitForSelector("text=Projects");
  // Start a session in the scratch folder through the API (it has no history, so it isn't listed).
  const id = await page.evaluate(async (cwd) => {
    const r = await fetch("/api/sessions/new", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd }) });
    return (await r.json()).id;
  }, proj);
  await page.goto(`${base}/#/s/${id}`);
  log("session", id);

  // Trust prompt: the terminal opens by itself and the banner explains.
  await page.waitForSelector("text=Claude Code is asking something in the terminal", { timeout: 60_000 });
  await page.waitForSelector(".xterm-rows", { timeout: 10_000 });
  await page.waitForTimeout(800);
  await shot("1-trust");
  log("trust prompt shown, terminal open");

  // The user answers in the terminal.
  await page.click(".xterm");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForSelector(".state[data-state='idle']", { timeout: 60_000 });
  log("idle");

  // Composer: multi-line message, Ctrl+Enter.
  await page.click("textarea[aria-label='Message Claude']");
  await page.keyboard.type("Read README.md.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Reply with the secret only.");
  await page.keyboard.press("Control+Enter");
  await page.waitForSelector(".state[data-state='running']", { timeout: 20_000 });
  await shot("2-running");
  log("running");
  await page.waitForSelector(".state[data-state='idle']", { timeout: 120_000 });
  await page.waitForSelector("article.assistant :text('PLUM-8')", { timeout: 20_000 });
  await page.keyboard.press("Control+`");
  await page.waitForTimeout(400);
  await shot("3-answer");
  log("answer rendered; terminal closed:", !(await page.$(".drawer")));

  // Permission card: Allow once.
  await page.click("textarea[aria-label='Message Claude']");
  await page.keyboard.type("Use the Bash tool to run exactly: mkdir ui-dir");
  await page.keyboard.press("Control+Enter");
  await page.waitForSelector("[aria-label='Permission request']", { timeout: 60_000 });
  await page.waitForTimeout(400);
  await shot("4-permission");
  log("permission card:", (await page.textContent("[aria-label='Permission request']")).replace(/\s+/g, " ").trim());
  await page.click("button:has-text('Allow once')");
  await page.waitForSelector("[aria-label='Permission request']", { state: "detached", timeout: 20_000 });
  await page.waitForSelector(".state[data-state='idle']", { timeout: 120_000 });
  log("ui-dir created:", fs.existsSync(path.join(proj, "ui-dir")));
  await page.waitForTimeout(1000);
  log("notifications:", JSON.stringify(await page.evaluate(() => window.__notes)));

  // Rail glyph and session state, then stop from the header.
  const glyph = await page.textContent(".glyph[data-st]").catch(() => null);
  log("rail glyph", glyph);
  await page.click("button.action:has-text('Stop')");
  await page.waitForSelector("button.action:has-text('Resume')", { timeout: 20_000 });
  await shot("5-stopped");
  log("stopped");

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  log("page width", width, "errors", errors);
} catch (e) {
  await shot("fail");
  console.error("FAILED", e.message, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await s.stop();
  const bin = findClaude();
  if (bin) {
    try {
      execFileSync(bin.path, ["purge", "-y", proj], { timeout: 30_000 });
    } catch {}
  }
}
