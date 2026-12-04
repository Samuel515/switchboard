// Browser check for M5: hints, attachments and conversion, drafts, context meter, usage and settings.
// Reads your real transcripts but starts no claude and sends nothing, so it uses no Claude usage.
// Usage: node scripts/ui-m5.mjs <outdir>
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const out = process.argv[2] ?? ".";
fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-m5-"));
process.env.SWITCHBOARD_HOME = path.join(dir, "home");

// A one-page PDF with a text layer.
const stream = "BT /F1 12 Tf 72 720 Td 14 TL (Webhook retry spec) Tj T* (Retries back off after 2 seconds.) Tj ET";
const pdf = path.join(dir, "spec.pdf");
fs.writeFileSync(
  pdf,
  `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n5 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\ntrailer << /Root 1 0 R >>\n%%EOF`,
  "latin1",
);

const { start } = await import("../dist/server/index.js");
const s = await start({ port: 0 });
const base = `http://127.0.0.1:${s.port}`;
const log = (...x) => console.log(new Date().toISOString().slice(11, 19), ...x);
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(m.text()));
const failed = [];
page.on("response", (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`));
const shot = (n) => page.screenshot({ path: path.join(out, n + ".png") });
const box = "textarea[aria-label='Message Claude']";

try {
  await page.goto(s.url);
  await page.waitForSelector("text=Projects", { timeout: 20_000 });
  for (let i = 0; i < 40 && !(await page.evaluate(() => fetch("/api/status").then((r) => r.json()).then((x) => !x.indexing))); i++) await page.waitForTimeout(500);
  // The biggest session, so the context meter has something to show.
  const id = await page.evaluate(async () => {
    const ss = await fetch("/api/sessions").then((r) => r.json());
    return ss.sort((a, b) => b.context_tokens - a.context_tokens)[0].id;
  });
  await page.goto(`${base}/#/s/${id}`);
  await page.waitForSelector(box, { timeout: 20_000 });
  log("context:", (await page.textContent("aside section:first-child")).replace(/\s+/g, " ").trim().slice(0, 160));

  // Hints.
  await page.fill(box, "fix it");
  await page.waitForSelector(".checks li", { timeout: 5_000 });
  log("hint:", (await page.textContent(".checks li")).replace(/\s+/g, " ").trim());
  await page.fill(box, "the header layout looks off on mobile in Header.svelte");
  await page.waitForTimeout(200);
  log("hint:", (await page.textContent(".checks li")).replace(/\s+/g, " ").trim());

  // Structure headings.
  await page.fill(box, "");
  await page.click("button:has-text('Goal · Context · Done when')");
  await page.click(".strip button:has-text('Goal')");
  await page.keyboard.type("Speed up the index.");
  await page.click(".strip button:has-text('Done when')");
  await page.keyboard.type("First scan under 3 s.");
  log("structured:", JSON.stringify(await page.inputValue(box)));

  // Attach a PDF, convert it.
  await page.setInputFiles(".attach input[type=file]", pdf);
  await page.waitForSelector(".atts li", { timeout: 10_000 });
  log("attached:", (await page.textContent(".atts li")).replace(/\s+/g, " ").trim());
  log("hint:", (await page.textContent(".checks")).replace(/\s+/g, " ").trim());
  await page.click(".atts button:has-text('Convert to Markdown')");
  await page.waitForSelector(".atts li:has-text('chars')", { timeout: 15_000 });
  log("converted:", (await page.textContent(".atts li")).replace(/\s+/g, " ").trim());
  await shot("m5-1-composer");

  // Draft survives a reload.
  await page.waitForTimeout(1200);
  await page.reload();
  await page.waitForSelector(box);
  await page.waitForTimeout(1000);
  log("draft after reload:", JSON.stringify((await page.inputValue(box)).slice(0, 40)));
  await page.fill(box, "");
  await page.waitForTimeout(900);

  // Mute a hint; it stays muted, and Settings can turn it back on.
  await page.fill(box, "fix it");
  await page.click(".checks button.mute");
  await page.waitForTimeout(300);
  log("after mute, hints:", await page.$$eval(".checks li", (x) => x.length));
  await page.fill(box, "");
  await page.waitForTimeout(900);

  await page.goto(`${base}/#/usage`);
  await page.waitForSelector(".totals", { timeout: 15_000 });
  log("usage:", (await page.textContent(".totals")).replace(/\s+/g, " ").trim(), "| days:", await page.$$eval(".chart .col", (x) => x.length));
  await shot("m5-2-usage");

  await page.goto(`${base}/#/settings`);
  await page.waitForSelector("h2:has-text('Ask, don')");
  log("muted shown unticked:", await page.isChecked("label:has-text(\"Short request that doesn't name a file\") input"));
  await page.check("label:has-text(\"Short request that doesn't name a file\") input");
  await page.waitForTimeout(400);
  log("settings saved:", JSON.stringify(await page.evaluate(() => fetch("/api/settings").then((r) => r.json()).then((x) => ({ muted: x.mutedChecks, ask: x.askDontGuess })))));
  await shot("m5-3-settings");

  log("page width", await page.evaluate(() => document.documentElement.scrollWidth), "errors", JSON.stringify(errors), "failed", JSON.stringify(failed));
} catch (e) {
  await shot("m5-fail");
  console.error("FAILED", e.message, JSON.stringify(errors), JSON.stringify(failed));
  process.exitCode = 1;
} finally {
  await browser.close();
  await s.stop();
}
