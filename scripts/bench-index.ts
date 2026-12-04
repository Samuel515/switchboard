// Index the real ~/.claude/projects into a throwaway db and report timings.
// Usage: SWITCHBOARD_HOME=<dir> npx tsx scripts/bench-index.ts
import { Index } from "../server/indexer.js";
import { projectsDir, ensureDataDir } from "../server/paths.js";
import { search } from "../server/search.js";
import { readTranscript } from "../server/transcript.js";

const say = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a);
say("start");
const idx = new Index(ensureDataDir() + "/index.db");
say("db open");
let t = Date.now();
const r = idx.scan(projectsDir(), (d, n) => say(`  ${d}/${n}`));
say("first scan", r, Date.now() - t, "ms");
t = Date.now();
say("second scan", idx.scan(projectsDir()), Date.now() - t, "ms");
console.table(idx.db.prepare("SELECT project, COUNT(*) n, MAX(last_at) last FROM sessions GROUP BY project_key ORDER BY last DESC").all());
console.table(idx.db.prepare("SELECT substr(title,1,50) title, prompts, replies, model, output_tokens out, context_tokens ctx, has_edits ed, entrypoint ep FROM sessions ORDER BY last_at DESC LIMIT 8").all());
say("indexed messages", idx.db.prepare("SELECT COUNT(*) n FROM msgs").get());
t = Date.now();
const hits = search(idx.db, { q: "cloudflare worker" });
say("search", Date.now() - t, "ms", hits.length, "hits");
for (const h of hits.slice(0, 3)) say("  ", h.title.slice(0, 40), "|", h.snippet.replace(/\x01|\x02/g, "|").slice(0, 100));
const big = idx.db.prepare("SELECT file, size FROM sessions ORDER BY size DESC LIMIT 1").get() as { file: string; size: number };
t = Date.now();
const tr = readTranscript(big.file);
say("largest transcript", (big.size / 1e6).toFixed(1), "MB →", tr.turns.length, "turns,", tr.files.length, "files edited,", Date.now() - t, "ms");
idx.close();
