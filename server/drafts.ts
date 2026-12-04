// Unsent prompts, kept on the server so they survive reloads and other tabs.
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./paths.js";

const file = () => path.join(dataDir(), "drafts.json");
let cache: Record<string, { text: string; at: number }> | null = null;
let timer: NodeJS.Timeout | null = null;

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    cache = {};
  }
  return cache!;
}

export function getDraft(key: string): string {
  return load()[key]?.text ?? "";
}

export function setDraft(key: string, text: string) {
  const d = load();
  if (text.trim()) d[key] = { text: text.slice(0, 200_000), at: Date.now() };
  else delete d[key];
  // Drafts untouched for 30 days go.
  for (const [k, v] of Object.entries(d)) if (Date.now() - v.at > 30 * 86400_000) delete d[k];
  timer ??= setTimeout(flush, 500);
}

export function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!cache) return;
  const tmp = file() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cache));
  fs.renameSync(tmp, file());
}
