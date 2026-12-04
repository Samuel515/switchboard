// Browser check for adding folders and groups. Starts no claude, so it uses no Claude usage.
// Usage: node scripts/ui-groups.mjs <outdir>
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const out = process.argv[2] ?? ".";
fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-groups-"));
process.env.SWITCHBOARD_HOME = path.join(dir, "home");
const a = path.join(dir, "site");
const b = path.join(dir, "api");
fs.mkdirSync(a);
fs.mkdirSync(b);

const { start } = await import("../dist/server/index.js");
const s = await start({ port: 0 });
const log = (...x) => console.log(new Date().toISOString().slice(11, 19), ...x);
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(m.text()));
const failed = [];
page.on("response", (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`));
const shot = (n) => page.screenshot({ path: path.join(out, n + ".png") });

try {
  await page.goto(s.url);
  await page.waitForSelector("nav button.add");

  // Add two folders by path. A bad path is refused with a clear message.
  for (const [p, ok] of [[path.join(dir, "missing"), false], [a, true], [b, true]]) {
    await page.click("nav button.add");
    await page.fill("input[aria-label='Folder path']", p);
    await page.click(".dialog button[type=submit]");
    if (ok) {
      await page.waitForSelector(`h1:has-text('${path.basename(p)}')`, { timeout: 10_000 });
      log("added", path.basename(p));
    } else {
      log("refused:", (await page.textContent(".dialog .error")).trim());
      await page.keyboard.press("Escape");
    }
  }

  // Group: starts in site, adds api.
  await page.click("nav button.add");
  await page.click("button[role=tab]:has-text('Group')");
  await page.fill("input[placeholder='Shop (all)']", "Whole app");
  await page.fill("input[placeholder='vp-all']", "app");
  await page.fill(".dialog input[placeholder='Client work']", "Clients");
  await page.selectOption(".dialog select", { label: `site · ${a}` });
  await page.locator(".dialog li").filter({ hasText: b }).locator("input[type=checkbox]").check();
  await shot("g1-dialog");
  await page.click(".dialog button[type=submit]");
  await page.waitForSelector("h1:has-text('Whole app')", { timeout: 10_000 });
  log("group page:", (await page.textContent(".head .name")).replace(/\s+/g, " ").trim());
  log("sidebar section:", await page.textContent("nav .section:has-text('Whole app') .label"));
  await shot("g2-group");

  // Duplicate alias is refused.
  await page.click("nav li:has-text('site') button");
  await page.click("button:has-text('Edit')");
  await page.fill("input[placeholder='shop']", "app");
  await page.click("form.edit button[type=submit]");
  log("duplicate alias:", (await page.textContent("p.error")).trim());

  // Delete the group: it asks first.
  await page.click("nav li:has-text('Whole app') button");
  await page.click("button:has-text('Edit')");
  await page.click("button:has-text('Delete group')");
  await page.click(".dialog button:has-text('Delete group')");
  await page.waitForSelector("nav li:has-text('Whole app')", { state: "detached", timeout: 10_000 });
  log("group deleted");
  log("page width", await page.evaluate(() => document.documentElement.scrollWidth), "errors", JSON.stringify(errors), "failed requests", JSON.stringify(failed));
} catch (e) {
  await shot("g-fail");
  console.error("FAILED", e.message, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  await s.stop();
}
