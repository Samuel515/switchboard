import { describe, expect, it } from "vitest";
import { Permissions } from "../server/hooks.js";

const req = (suggestions: unknown[] = []) => ({
  session_id: "s1",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "mkdir out\nmore" },
  permission_suggestions: suggestions,
});

describe("permission requests", () => {
  it("holds a request until the user decides", async () => {
    const changes: string[] = [];
    const p = new Permissions((id) => changes.push(id));
    const held = p.hold(req(), new Promise(() => {}));
    const pending = p.pending("s1")!;
    expect(pending).toMatchObject({ tool: "Bash", summary: "mkdir out" });
    expect(pending.always).toBeUndefined(); // nothing Claude Code would offer
    expect(p.decide("s1", pending.reqId, "allow")).toBe(true);
    expect(await held).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
    expect(p.pending("s1")).toBeUndefined();
    expect(p.decide("s1", pending.reqId, "deny")).toBe(false); // already answered
    expect(changes).toEqual(["s1", "s1"]);
  });

  it("keeps 'always allow' to Claude Code's own suggestions, for this session only", async () => {
    const p = new Permissions(() => {});
    const held = p.hold(
      req([
        { type: "addDirectories", directories: ["C:\proj"], destination: "localSettings" },
        { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }], behavior: "allow", destination: "projectSettings" },
        { type: "setMode", mode: "acceptEdits", destination: "session" },
      ]),
      new Promise(() => {}),
    );
    const pending = p.pending("s1")!;
    expect(pending.always).toBe("access to C:\proj, Bash(npm test:*)");
    p.decide("s1", pending.reqId, "always");
    const out = (await held) as { hookSpecificOutput: { decision: { updatedPermissions: { type: string; destination: string }[] } } };
    const ups = out.hookSpecificOutput.decision.updatedPermissions;
    expect(ups.map((u) => u.type)).toEqual(["addDirectories", "addRules"]);
    expect(ups.every((u) => u.destination === "session")).toBe(true);
  });

  it("lets go when Claude Code drops the request (answered in the terminal)", async () => {
    const p = new Permissions(() => {});
    let close!: () => void;
    const held = p.hold(req(), new Promise<void>((r) => (close = r)));
    const { reqId } = p.pending("s1")!;
    close();
    expect(await held).toEqual({});
    expect(p.pending("s1")).toBeUndefined();
    expect(p.decide("s1", reqId, "allow")).toBe(false);
  });

  it("denies with a reason, and only for the right session", async () => {
    const p = new Permissions(() => {});
    const held = p.hold(req(), new Promise(() => {}));
    const { reqId } = p.pending("s1")!;
    expect(p.decide("other", reqId, "allow")).toBe(false);
    p.decide("s1", reqId, "deny");
    expect(await held).toMatchObject({ hookSpecificOutput: { decision: { behavior: "deny" } } });
  });
});
