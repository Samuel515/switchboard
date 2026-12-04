// Claude Code hooks for sessions Switchboard starts. They're added with --settings, so the
// user's own settings files are never touched. All hooks are HTTP hooks: if Switchboard isn't
// reachable the request fails, which Claude Code treats as "no decision", so it carries on normally.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { summarize } from "./transcript.js";

/** Seconds Claude Code waits on a held permission request before giving up on it. */
export const PERMISSION_TIMEOUT = 300;

const EVENTS = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Notification", "Stop", "StopFailure", "SessionEnd"];

/** Writes the settings file Switchboard passes to every claude it starts. The token stays in the env. */
export function writeHookSettings(dir: string, port: number): string {
  const url = `http://127.0.0.1:${port}/hooks`;
  const hook = (timeout?: number) => ({
    type: "http",
    url,
    headers: { Authorization: "Bearer $SB_HOOK_TOKEN" },
    allowedEnvVars: ["SB_HOOK_TOKEN"],
    ...(timeout ? { timeout } : { timeout: 10 }),
  });
  const hooks: Record<string, unknown> = Object.fromEntries(EVENTS.map((e) => [e, [{ hooks: [hook()] }]]));
  hooks.PermissionRequest = [{ hooks: [hook(PERMISSION_TIMEOUT)] }];
  const file = path.join(dir, "hooks-settings.json");
  fs.writeFileSync(file, JSON.stringify({ hooks }, null, 2));
  return file;
}

export type PermissionSuggestion = {
  type: string;
  rules?: { toolName: string; ruleContent?: string }[];
  directories?: string[];
  behavior?: string;
  mode?: string;
  destination?: string;
};

export type PendingPermission = {
  reqId: string;
  sessionId: string;
  tool: string;
  summary: string;
  input: Record<string, unknown>;
  /** What "Always allow" would allow, from Claude Code's own suggestions. Absent: no such option. */
  always?: string;
  at: number;
};

export type Decision = "allow" | "always" | "deny";

type Held = PendingPermission & { suggestions: PermissionSuggestion[]; resolve: (body: object) => void };

/** Permission requests held open until the user decides in the browser, or answers in the terminal. */
export class Permissions {
  private held = new Map<string, Held>();

  constructor(private onChange: (sessionId: string) => void) {}

  pending(sessionId: string): PendingPermission | undefined {
    for (const h of this.held.values()) if (h.sessionId === sessionId) return strip(h);
    return undefined;
  }

  /**
   * Holds a PermissionRequest until decided. `closed` resolves when Claude Code drops the
   * request, which happens when the user answers in the terminal first.
   */
  hold(payload: Record<string, unknown>, closed: Promise<void>): Promise<object> {
    const sessionId = String(payload.session_id ?? "");
    const tool = String(payload.tool_name ?? "");
    const input = (payload.tool_input ?? {}) as Record<string, unknown>;
    const suggestions = (Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : []) as PermissionSuggestion[];
    const reqId = crypto.randomUUID();
    if (process.env.SB_DEBUG_HOOKS) fs.appendFileSync(process.env.SB_DEBUG_HOOKS, JSON.stringify(payload.permission_suggestions) + "\n");
    return new Promise((resolve) => {
      const done = (body: object) => {
        if (!this.held.delete(reqId)) return;
        clearTimeout(timer);
        resolve(body);
        this.onChange(sessionId);
      };
      // Give up just before Claude Code does; it then keeps its own terminal prompt.
      const timer = setTimeout(() => done({}), (PERMISSION_TIMEOUT - 10) * 1000);
      this.held.set(reqId, { reqId, sessionId, tool, input, summary: summarize(tool, input), always: alwaysLabel(tool, suggestions), suggestions, at: Date.now(), resolve: done });
      closed.then(() => done({}));
      this.onChange(sessionId);
    });
  }

  decide(sessionId: string, reqId: string, d: Decision): boolean {
    const h = this.held.get(reqId);
    if (!h || h.sessionId !== sessionId) return false;
    const decision: Record<string, unknown> =
      d === "deny" ? { behavior: "deny", message: "The user denied this in Switchboard." } : { behavior: "allow" };
    if (d === "always") decision.updatedPermissions = sessionRules(h);
    h.resolve({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
    return true;
  }

  /** The session ended: let go of anything it was waiting on. */
  drop(sessionId: string) {
    for (const h of [...this.held.values()]) if (h.sessionId === sessionId) h.resolve({});
  }
}

const strip = ({ reqId, sessionId, tool, summary, input, always, at }: Held): PendingPermission => ({ reqId, sessionId, tool, summary, input, always, at });

/**
 * Claude Code's own "always allow" suggestions (allow rules, folder access), kept to this session
 * so nothing is written to settings files. Mode switches are left out: that's a different choice.
 */
function sessionRules(h: Held): PermissionSuggestion[] {
  return usable(h.suggestions).map((s) => ({ ...s, destination: "session" }));
}

const usable = (suggestions: PermissionSuggestion[]) =>
  suggestions.filter((s) => (s.type === "addRules" && s.behavior === "allow" && s.rules?.length) || (s.type === "addDirectories" && s.directories?.length));

function alwaysLabel(_tool: string, suggestions: PermissionSuggestion[]): string | undefined {
  const parts = usable(suggestions).flatMap((s) =>
    s.type === "addDirectories" ? s.directories!.map((d) => `access to ${d}`) : s.rules!.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)),
  );
  return parts.length ? parts.join(", ") : undefined;
}
