// Tips live in tips/*.md: front matter with an id and a `when` condition, then the text.
// Conditions are plain comparisons joined by "and", evaluated in the browser on session data:
//   context >= 75 · prompts >= 30 · attachment == pdf · repeated >= 2 · switchedTopic == 1
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Tip = { id: string; when: { key: string; op: string; value: string }[]; text: string; open?: string };

let cache: Tip[] | null = null;

export function loadTips(): Tip[] {
  if (cache) return cache;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = [path.join(here, "..", "tips"), path.join(here, "..", "..", "tips")].find((d) => fs.existsSync(d));
  const tips: Tip[] = [];
  if (dir) {
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
      const t = parseTip(fs.readFileSync(path.join(dir, f), "utf8"));
      if (t) tips.push(t);
    }
  }
  return (cache = tips);
}

export function parseTip(src: string): Tip | null {
  const m = src.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!meta.id || !meta.when) return null;
  const when = meta.when.split(/\s+and\s+/).map((c) => {
    const x = c.match(/^(\w+)\s*(>=|<=|==|>|<)\s*(\S+)$/);
    return x ? { key: x[1]!, op: x[2]!, value: x[3]! } : null;
  });
  if (when.some((w) => !w)) return null;
  return { id: meta.id, when: when as Tip["when"], text: m[2]!.trim(), open: meta.open };
}
