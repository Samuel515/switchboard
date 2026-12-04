import { describe, expect, it } from "vitest";
import { classify, inputBox } from "../server/screen.js";

// Screens captured from Claude Code 2.1.336 during the M0 spike (docs/verified-behaviour.md).
const rule = "─".repeat(120);
const screen = (s: string) => s.split("\n");

describe("screen classifier", () => {
  it("sees the input box as idle, with the permission mode", () => {
    const s = classify(screen(`● Codeword: MANGO-7.\n✻ Baked for 5s · done 0:37\n${rule}\n❯ \n${rule}\n  ⏸ manual mode on · ? for shortcuts`));
    expect(s).toEqual({ state: "idle", mode: "manual" });
  });

  it("sees a typed but unsent prompt as idle", () => {
    expect(classify(screen(`${rule}\n❯ Use the Bash tool to run exactly: echo hi\n${rule}\n  ⏵⏵ auto mode on (shift+tab to cycle)`)).state).toBe("idle");
  });

  it("sees a multi-line prompt in the input box as idle, and reads it", () => {
    const lines = screen(`Advisor Tool is on\n${rule}\n❯ Read README.md.\n  Reply with the secret only.\n${rule}\n  ⏵⏵ auto mode on (shift+tab to cycle)`);
    expect(classify(lines)).toEqual({ state: "idle", mode: "auto" });
    expect(inputBox(lines)).toBe("Read README.md.\nReply with the secret only.");
    expect(inputBox(screen(`${rule}\n❯ \n${rule}`))).toBe("");
  });

  it("sees a turn in progress as running", () => {
    expect(classify(screen(`● Reading files…\n✻ Thinking… (12s · esc to interrupt)\n${rule}\n❯ \n${rule}`)).state).toBe("running");
  });

  it("sees the folder trust prompt as needing the user", () => {
    const s = classify(
      screen(` Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source\n project, or work from your team).\n Security guide\n ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel`),
    );
    expect(s.state).toBe("needs-you");
    expect(s.question).toBe("Is this a project you created or one you trust?");
  });

  it("sees the --add-dir trust question as needing the user", () => {
    const s = classify(
      screen(
        ` Adding a new directory:\n C:\\work\\extra\n This session hasn't worked here before. Is this a directory you created or one you trust?\n Security guide\n ❯ No, start without it\n   Yes, add it\n Esc to exit · To add it, press ↓ to Yes, then Enter · To start without it, press ↓ ↑, then Enter`,
      ),
    );
    expect(s).toMatchObject({ state: "needs-you", question: "This session hasn't worked here before. Is this a directory you created or one you trust?" });
  });

  it("isn't fooled by 'Esc to cancel' under the input box", () => {
    const s = classify(
      screen(`● Usage limit reached · set to continue automatically at 12:20pm\n${rule}\n❯ \n${rule}\n ⚠ Usage limit reached · limit resets 12:20pm\n   Continuing automatically at 12:20pm · Esc to cancel\n ⏸ manual mode on · ? for shortcuts`),
    );
    expect(s.state).toBe("idle");
  });

  it("finds a dialog drawn above empty rows", () => {
    const top = ` Quick safety check\n ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel`;
    expect(classify(screen(top + "\n".repeat(30))).state).toBe("needs-you");
  });

  it("sees a permission prompt as needing the user", () => {
    const s = classify(
      screen(` Create directory sb-perm-dir\n╌╌╌╌\n mkdir sb-perm-dir\n╌╌╌╌\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access\n   4. No\n Esc to cancel · Tab to amend`),
    );
    expect(s).toMatchObject({ state: "needs-you", question: "Do you want to proceed?" });
  });

  it("sees first-run setup as needing the user", () => {
    expect(classify(screen(`Security notes:\n1. Claude can make mistakes.\nPress Enter to continue`)).state).toBe("needs-you");
  });

  it("is starting before anything usable is drawn", () => {
    expect(classify(screen(` ▐▛███▜▌   Claude Code v2.1.336\n`)).state).toBe("starting");
  });
});
