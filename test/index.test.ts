import { describe, expect, it, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Index } from "../server/indexer.js";
import { buildFromText, readTranscript, summarize } from "../server/transcript.js";
import { ftsQuery, search } from "../server/search.js";
import { normalizePath, projectKey } from "../server/jsonl.js";

const ID = "11111111-1111-4111-8111-111111111111";
const fixture = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "basic.jsonl"), "utf8");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sb-test-"));
  const proj = path.join(dir, "projects", "c--Projects-shop");
  fs.mkdirSync(proj, { recursive: true });
  const file = path.join(proj, `${ID}.jsonl`);
  return { dir, file, root: path.join(dir, "projects"), index: new Index(path.join(dir, "index.db")) };
}

describe("indexer", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it("indexes a session from its transcript", () => {
    fs.writeFileSync(t.file, fixture);
    t.index.scan(t.root);
    const s = t.index.get(ID)!;
    expect(s.project).toBe("C:\\Projects\\shop"); // first cwd, drive upper-cased
    expect(s.title).toBe("Webhook retry backoff"); // ai-title wins over the first prompt
    expect(s.prompts).toBe(2); // task notifications, commands, meta and sidechains don't count
    expect(s.replies).toBe(2); // msg_1 spans two entries
    expect(s.output_tokens).toBe(70);
    expect(s.context_tokens).toBe(42505);
    expect(s.has_edits).toBe(1);
    expect(s.git_branch).toBe("fix/retry");
    expect(s.entrypoint).toBe("claude-vscode");
  });

  it("searches user and assistant text only", () => {
    fs.writeFileSync(t.file, fixture);
    t.index.scan(t.root);
    expect(search(t.index.db, { q: "backs off" }).map((h) => h.role)).toEqual(["assistant"]);
    expect(search(t.index.db, { q: "jitt" })).toHaveLength(1); // last word is a prefix
    expect(search(t.index.db, { q: "sidechain" })).toHaveLength(0);
    expect(search(t.index.db, { q: "meta text" })).toHaveLength(0);
    expect(search(t.index.db, { q: "updated" })).toHaveLength(0); // tool output isn't indexed
  });

  it("reads only appended bytes when a transcript grows", () => {
    const lines = fixture.split("\n");
    fs.writeFileSync(t.file, lines.slice(0, 5).join("\n") + "\n");
    t.index.scan(t.root);
    expect(t.index.get(ID)!.prompts).toBe(1);
    // A half-written line is left for next time.
    fs.appendFileSync(t.file, lines.slice(5).join("\n").slice(0, -20));
    t.index.indexFile(t.file);
    const partial = t.index.get(ID)!;
    fs.writeFileSync(t.file, fixture);
    t.index.indexFile(t.file);
    const s = t.index.get(ID)!;
    expect(partial.prompts).toBe(1);
    expect(s.prompts).toBe(2);
    expect(s.replies).toBe(2); // the reply spanning the boundary is counted once
    expect(search(t.index.db, { q: "jitter" })).toHaveLength(1);
    expect(search(t.index.db, { q: "retry" }).length).toBeGreaterThan(0);
  });

  it("forgets transcripts Claude Code deleted", () => {
    fs.writeFileSync(t.file, fixture);
    t.index.scan(t.root);
    fs.rmSync(t.file);
    t.index.scan(t.root);
    expect(t.index.get(ID)).toBeUndefined();
    expect(search(t.index.db, { q: "retry" })).toHaveLength(0);
  });

  it("skips set-aside copies", () => {
    fs.writeFileSync(t.file.replace(".jsonl", ".orphaned-1-x.jsonl"), fixture);
    fs.writeFileSync(t.file + ".superseded-1", fixture);
    expect(t.index.scan(t.root).total).toBe(0);
  });
});

describe("transcript", () => {
  const tr = buildFromText(fixture);

  it("extends a growing transcript instead of rebuilding it", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sb-tr-")), `${ID}.jsonl`);
    const lines = fixture.split("\n");
    fs.writeFileSync(file, lines.slice(0, 6).join("\n") + "\n" + lines[6]!.slice(0, 30)); // half-written last line
    const first = readTranscript(file);
    expect(first.turns).toHaveLength(2);
    fs.writeFileSync(file, fixture);
    const grown = readTranscript(file);
    expect(JSON.stringify(grown.turns)).toBe(JSON.stringify(tr.turns));
  });

  it("merges Claude's replies between prompts into one turn", () => {
    expect(tr.turns.map((x) => x.kind)).toEqual(["user", "assistant", "event", "user", "user"]);
    const a = tr.turns[1]!;
    expect(a.kind === "assistant" && a.parts.map((p) => p.t)).toEqual(["thinking", "tool", "text"]);
  });

  it("pairs tool results and counts edit lines", () => {
    const a = tr.turns[1]!;
    const tool = a.kind === "assistant" ? a.parts.find((p) => p.t === "tool") : undefined;
    expect(tool?.t === "tool" && tool.tool.result?.text).toBe("The file has been updated.");
    expect(tool?.t === "tool" && tool.tool.stat).toEqual({ add: 2, del: 1 });
    expect(tr.files).toEqual(["c:\\Projects\\shop\\src\\webhooks\\retry.ts"]);
  });

  it("maps every entry to its turn, for search hits", () => {
    expect(tr.at.get("a3")).toBe(1);
    expect(tr.at.get("r1")).toBe(1);
  });

  it("shows commands, notices and images plainly", () => {
    expect(tr.turns[2]).toMatchObject({ kind: "event", text: 'Background task: Background command "npm test" completed' });
    expect(tr.turns[3]).toMatchObject({ kind: "user", command: { name: "/compact", args: "focus on tests" } });
    expect(tr.turns[4]).toMatchObject({ kind: "user", text: "Now add a test for the jitter", images: 1 });
  });

  it("summarizes tool calls", () => {
    expect(summarize("Bash", { command: "npm test\n--watch" })).toBe("npm test");
    expect(summarize("Grep", { pattern: "retry", path: "src" })).toBe("retry  in src");
  });
});

describe("helpers", () => {
  it("normalizes Windows drive letters", () => {
    expect(normalizePath("c:\\Users\\x")).toBe("C:\\Users\\x");
    if (process.platform === "win32") expect(projectKey("C:\\Users\\X")).toBe(projectKey("c:\\users\\x"));
  });

  it("builds safe FTS queries", () => {
    expect(ftsQuery('retry "logic')).toBe('"retry" "logic"*');
    expect(ftsQuery("  ")).toBeNull();
    expect(ftsQuery("NOT OR AND")).toBe('"NOT" "OR" "AND"*');
  });
});
