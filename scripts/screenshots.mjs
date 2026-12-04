// README screenshots from made-up sessions, so no real project or conversation appears.
// Usage: node scripts/screenshots.mjs   (writes docs/screenshots/*.png; starts no claude)
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sb-demo-"));
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
process.env.SWITCHBOARD_HOME = path.join(root, "home");
const out = path.resolve("docs/screenshots");
fs.mkdirSync(out, { recursive: true });

const base = path.join(root, "work");
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();
const projects = { "shop-web": [], "shop-api": [], "docs-site": [] };
for (const p of Object.keys(projects)) fs.mkdirSync(path.join(base, p), { recursive: true });

/** One session: [user text, [assistant parts]] pairs. Parts: string, or {tool, input, result}. */
function session(project, title, turns, startMinutesAgo) {
  const id = crypto.randomUUID();
  const cwd = path.join(base, project);
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  let t = startMinutesAgo;
  let parent = null;
  let ctx = 38_000;
  const push = (o) => {
    const uuid = crypto.randomUUID();
    lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, uuid, timestamp: minutesAgo(t), cwd, sessionId: id, entrypoint: "cli", gitBranch: "main", ...o }));
    parent = uuid;
    t -= 0.4;
  };
  for (const [user, parts] of turns) {
    push({ type: "user", message: { role: "user", content: user } });
    let n = 0;
    for (const part of parts) {
      ctx += 2_400;
      const mid = `msg_${id.slice(0, 8)}_${n++}`;
      const usage = { input_tokens: 40, cache_read_input_tokens: ctx, cache_creation_input_tokens: 900, output_tokens: 180 };
      if (typeof part === "string") push({ type: "assistant", message: { id: mid, role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: part }], usage } });
      else {
        const tid = "toolu_" + crypto.randomUUID().slice(0, 12);
        push({ type: "assistant", message: { id: mid, role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id: tid, name: part.tool, input: part.input }], usage } });
        push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content: part.result ?? "" }] } });
      }
    }
  }
  lines.push(JSON.stringify({ type: "ai-title", aiTitle: title, sessionId: id }));
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.join("\n") + "\n");
  return id;
}

const web = (f) => path.join(base, "shop-web", f);
const api = (f) => path.join(base, "shop-api", f);
const checkout = session(
  "shop-web",
  "Checkout button stays disabled",
  [
    [
      "The checkout button stays disabled after the address form is filled. Fix it in @src/checkout/AddressForm.svelte.\n\nDone when: the button enables once all required fields are valid.",
      [
        { tool: "Read", input: { file_path: web("src/checkout/AddressForm.svelte") }, result: "…" },
        { tool: "Grep", input: { pattern: "isValid", path: "src/checkout" }, result: "src/checkout/AddressForm.svelte:42" },
        "The button reads `isValid`, but `isValid` is only recomputed on blur, so the last field never counts until you click away.",
        {
          tool: "Edit",
          input: { file_path: web("src/checkout/AddressForm.svelte"), old_string: "  $: isValid = touched && validate(form);", new_string: "  $: isValid = validate(form);\n  $: showErrors = touched;" },
          result: "The file has been updated.",
        },
        { tool: "Bash", input: { command: "npm test -- checkout" }, result: "✓ 14 tests passed" },
        "Fixed. Validity is now computed on every change, and errors still only show after the first blur. All 14 checkout tests pass.",
      ],
    ],
  ],
  95,
);
session(
  "shop-api",
  "Retry failed payment webhooks",
  [
    [
      "Add exponential backoff to webhook retries in @src/webhooks/retry.ts. Max 5 attempts.",
      [
        { tool: "Read", input: { file_path: api("src/webhooks/retry.ts") }, result: "…" },
        {
          tool: "Edit",
          input: { file_path: api("src/webhooks/retry.ts"), old_string: "const delay = 1000;", new_string: "const delay = Math.min(1000 * 2 ** attempt, 30_000);\nif (attempt >= 5) return giveUp(event);" },
          result: "The file has been updated.",
        },
        "Retries now back off 1s, 2s, 4s, 8s and 16s, then give up and log the event for manual replay.",
      ],
    ],
  ],
  40,
);
session("docs-site", "Fix broken links in the API guide", [["Find and fix broken links in docs/api/*.md", [{ tool: "Bash", input: { command: "npx linkinator docs/api" }, result: "3 broken links" }, "Fixed 3 links: two moved pages and one typo."]]], 300);

const { start } = await import("../dist/server/index.js");
const s = await start({ port: 0 });
const url = `http://127.0.0.1:${s.port}`;
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1.5 });
const shot = (n) => page.screenshot({ path: path.join(out, n + ".png") });
try {
  await page.goto(s.url);
  await page.waitForSelector("text=shop-web", { timeout: 20_000 });
  for (let i = 0; i < 20 && !(await page.evaluate(() => fetch("/api/status").then((r) => r.json()).then((x) => !x.indexing))); i++) await page.waitForTimeout(300);
  await page.evaluate(async () => {
    const ps = await fetch("/api/projects").then((r) => r.json());
    const key = (n) => ps.find((p) => p.path.endsWith(n)).key;
    const meta = (k, alias, section) => fetch("/api/projects/meta", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: k, alias, section }) });
    await meta(key("shop-web"), "web", "Shop");
    await meta(key("shop-api"), "api", "Shop");
    await meta(key("docs-site"), "docs", "");
  });
  await page.goto(`${url}/#/w`);
  await page.reload();
  await page.waitForSelector("article");
  await page.fill("textarea", "@api add a test for the 5th retry giving up");
  await page.waitForTimeout(800);
  await shot("workspace");

  await page.goto(`${url}/#/s/${checkout}`);
  await page.waitForSelector("article.assistant");
  await page.click("article .tool:has-text('Edit') button.line");
  await page.waitForTimeout(400);
  await shot("session");

  await page.keyboard.press("Control+Shift+F");
  await page.keyboard.type("retry");
  await page.waitForTimeout(700);
  await shot("search");
  await page.keyboard.press("Escape");

  await page.goto(`${url}/#/usage`);
  await page.waitForSelector(".totals");
  await shot("usage");
  console.log("wrote", fs.readdirSync(out).join(", "));
} finally {
  await browser.close();
  await s.stop();
}
