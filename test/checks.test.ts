import { describe, expect, it } from "vitest";
import { runChecks, tipMatches, tipVars, windowFor } from "../web/src/lib/checks.js";
import { parseTip } from "../server/tips.js";
import { clean } from "../server/attachments.js";

describe("pre-send checks", () => {
  it("asks for a file name on short vague requests", () => {
    expect(runChecks("fix it please", []).map((c) => c.id)).toEqual(["vague"]);
    expect(runChecks("fix the bug in @src/api/webhook.ts", [])).toEqual([]);
    expect(runChecks("fix the bug on line 40 of retry.ts", [])).toEqual([]);
  });

  it("suggests attaching a design when one is mentioned", () => {
    expect(runChecks("the header layout looks off on mobile in Header.svelte", []).map((c) => c.id)).toEqual(["image"]);
    expect(runChecks("the header layout looks off", [{ name: "a.png", kind: "image" }])).toEqual([]);
  });

  it("flags long pasted logs", () => {
    const log = Array.from({ length: 250 }, (_, i) => `    at fn${i} (src/x.ts:${i}:1)`).join("\n");
    expect(runChecks("why does this fail?\n" + log, []).map((c) => c.id)).toContain("bigpaste");
    expect(runChecks(Array.from({ length: 250 }, (_, i) => `line ${i} of a poem`).join("\n"), []).map((c) => c.id)).not.toContain("bigpaste");
  });

  it("asks for done-when on long prompts", () => {
    const long = "Refactor the payment flow so that ".concat("it handles retries and partial failures cleanly ".repeat(12));
    expect(runChecks(long, []).map((c) => c.id)).toContain("donewhen");
    expect(runChecks(long + "\nDone when: the retry tests pass.", []).map((c) => c.id)).not.toContain("donewhen");
  });

  it("offers to convert documents, and respects muted checks", () => {
    expect(runChecks("summarise this", [{ name: "spec.pdf", kind: "pdf" }])).toMatchObject([{ id: "convert", action: "convert" }]);
    expect(runChecks("summarise this", [{ name: "spec.pdf", kind: "pdf", converted: true }])).toEqual([]);
    expect(runChecks("fix it", [], ["vague"])).toEqual([]);
  });
});

describe("tips", () => {
  it("parses tip files and matches conditions", () => {
    const t = parseTip("---\nid: compact\nwhen: context >= 75 and prompts > 3\n---\nRun /compact.\n")!;
    expect(t).toMatchObject({ id: "compact", text: "Run /compact." });
    expect(tipMatches(t, { context: 80, prompts: 4 })).toBe(true);
    expect(tipMatches(t, { context: 80, prompts: 3 })).toBe(false);
    expect(tipMatches(parseTip("---\nid: x\nwhen: attachment == pdf\n---\nx")!, { attachment: "pdf" })).toBe(true);
    expect(parseTip("no front matter")).toBeNull();
    expect(parseTip("---\nid: x\nwhen: context is big\n---\nx")).toBeNull();
  });

  it("derives tip inputs from the session", () => {
    const v = tipVars({ contextPct: 76.4, prompts: ["a", "it's still not working", "same error again"], edits: 2, draft: "", attachments: [] });
    expect(v).toMatchObject({ context: 76, prompts: 3, repeated: 2 });
  });
});

describe("context windows", () => {
  it("matches models by name, with a default", () => {
    const table = { opus: 1_000_000, haiku: 200_000, default: 150_000 };
    expect(windowFor("claude-opus-5-5", table)).toBe(1_000_000);
    expect(windowFor("claude-haiku-5-5", table)).toBe(200_000);
    expect(windowFor("something-else", table)).toBe(150_000);
    expect(windowFor(null, table)).toBe(150_000);
  });
});

describe("text cleaning", () => {
  it("drops decorative emoji and long symbol runs", () => {
    expect(clean("🚀 Launch ✅ done\n==========\n\n\n\nnext   ")).toBe("Launch  done\n===\n\nnext\n");
  });
});
