# Verified behaviour (M0 spike)

Checked on Windows 11, Claude Code 2.1.336 (standalone, `~/.local/bin/claude.exe`) and 2.1.335 (VS Code bundled), node-pty 1.x, Node 22. Spike code: `spike/spike.mjs`. Docs: code.claude.com/docs, read 2026-12-03.

## Summary

| Assumption | Result | Notes |
| --- | --- | --- |
| node-pty installs without build tools | Yes | Prebuilt `win32-x64` binary. ConPTY works. |
| `--session-id <uuid>` | Yes | Transcript file is created on the **first prompt**, not at spawn. |
| `--settings <file>` merges | Yes | Applies above user/project/local settings, below managed. Hooks from `--settings` and from the project's `.claude/settings.json` both ran. |
| `--append-system-prompt` in interactive mode | Yes | |
| `--add-dir` | Yes | Session stored under the primary folder's project dir. Asks a separate trust question for the added folder. |
| `--resume <id>` | Yes | Appends to the same JSONL. |
| Bracketed paste | Yes | Multi-line paste + `\r` arrives as one message. JSONL holds the full text, no `[Pasted text]` placeholder. |
| `@"path with spaces"` | Yes | Quoted absolute path works. |
| Permission hook | Yes | `PermissionRequest` HTTP hook can hold its response and answer `allow`. |
| JSONL shapes | Mostly as planned | Many more entry types than expected. See below. |
| `cleanupPeriodDays` | Yes | Default 30, minimum 1, in `~/.claude/settings.json`. |
| Resume a VS Code-created session | Yes | `--resume <id> --fork-session` on a VS Code session showed its history. Original file's size and mtime unchanged. |
| Answering in the terminal while the hook is held | Safe | The terminal answer wins and the hook connection is dropped at once. See below. |

## Design changes this forces

1. **Read the screen with a terminal emulator.** Claude Code positions text with cursor moves (`ESC[nC`, absolute moves), so raw pty output isn't readable text. Run `@xterm/headless` server-side per live session, and read `buffer.active` for any screen detection. The browser's xterm view gets the same raw stream.
2. **Startup questions vary and must be shown to the user.** Seen so far:
   - First run of the CLI: theme picker and security notes.
   - Folder trust. Default is **"No, exit"**, so a blind Enter exits.
   - `--add-dir` trust ("No, start without it" / "Yes, add it").
   - "Claude in Chrome extension detected".

   Detect a select prompt (`❯` option lines plus "Enter to confirm") and open the raw terminal so the user answers it. Never answer these automatically, and never write trust into `~/.claude.json`. Only send the first prompt once the input box shows. Key on the empty `❯` input line between two rules, not on the mode text in the footer ("manual mode on" / "auto mode on" varies).
3. **Native HTTP hooks replace most of `hook.js`.** `type: "http"` hooks POST the event JSON to a URL. Headers support `$VAR` with `allowedEnvVars`, so the token goes in `Authorization: Bearer $SB_TOKEN` and the value lives only in the pty env. Connection failure or non-2xx is a non-blocking error (fails open), which is what we want, so don't set `onFailure: "block"`.
   - Exceptions: `SessionStart` accepts only `command`/`mcp_tool` hooks. It isn't needed, because `--session-id` gives the mapping. `SessionEnd` HTTP fires (1.5s budget).
   - Set `timeout` explicitly on `PermissionRequest` (default 600s).
4. **"Active elsewhere" check: use `claude agents --json`.** It lists every running interactive session on the machine. Confirmed for VS Code sessions (entrypoint `claude-vscode`) and this desktop-app session. Each entry has `sessionId`, `cwd`, `pid` and `status` (`idle`/`busy`). Use it instead of the 60s mtime rule. Keep mtime only as a fallback.
5. **Strip the parent's Claude env.** When Switchboard itself runs inside a Claude Code session, the env has ~30 `CLAUDE*`/`ANTHROPIC*` variables, including `ANTHROPIC_BASE_URL` pointing at the desktop app. Remove all of them before spawning, or the child behaves like a nested session.
6. **Permission mode comes from the user's settings.** This machine defaults to Auto mode, where `PermissionRequest` rarely fires. Read-only commands such as `echo` don't prompt even in manual mode. Show the current mode in the session header; don't force one.

## Permission hook detail

- The request shows in the terminal at the same time the hook is held, with options "1. Yes / 2. Yes, and always allow… / 3. switch to auto mode / 4. No".
- The hook's `allow` resolved it, and the transcript says "Allowed by PermissionRequest hook".
- Response body:
  ```json
  { "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": { "behavior": "allow" } } }
  ```
- "Always allow for this session" maps to `decision.updatedPermissions` with an `addRules` entry.
- Deny: `behavior: "deny"`, optional `message`, `interrupt`.
- If the user answers in the terminal first, Claude Code closes the hook's HTTP connection immediately. Tested: pressed "4" (No) while the hook was held, then the hook tried to answer `allow` 3s later. The connection was already gone, and the command didn't run ("Did not run 1 call · Interrupted").
  - Watch `res.on("close")` before `res.end` and remove the card when it fires. A late click can never override the terminal.
  - Note: `req.on("close")` fires as soon as the body is read on Node 22, so it is not a cancel signal.

## Hook events seen per turn

`UserPromptSubmit` → `PreToolUse` → (`PermissionRequest`) → `PostToolUse` → `Stop`, then `SessionEnd` on `/exit`. Every request carried the token header. Per the docs (not observed here), `Notification` fires for a permission prompt only after it has waited ~6s.

Documented events also include `PostToolUseFailure`, `PostToolBatch`, `StopFailure`, `SubagentStart`/`SubagentStop`, `PermissionDenied`, `CwdChanged` and `InstructionsLoaded`.

## JSONL

Surveyed 11 session files (310 MB) plus spike sessions.

- **Entry types:**
  - Chat: `user`, `assistant`, `system`.
  - Internal: `api-request`, `api-request-blob`, `api-request-shape`, `attachment`, `last-prompt`, `ai-title`, `custom-title`, `mode`, `permission-mode`, `session-owner`, `atis-latch`, `data-flow-records`, `queue-operation`, `file-history-*`, `tools-used`, `cost-state`, and others.
  - Index `user` and `assistant` entries with `isSidechain` false. `api-request-blob` duplicates message content and accounts for most of the size: one tiny spike turn wrote ~400 KB. Filter on the `"type":"…"` prefix before `JSON.parse`.
- **Content blocks:** `text`, `thinking`, `tool_use`, `tool_result`, `image`, `document`, `server_tool_use`, `advisor_tool_result`. User content can be a plain string or a block array.
- **Usage fields:** `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens` (plus `server_tool_use`, `service_tier`, `iterations`, …).
  - Context in use = input + cache_read + cache_creation, about 47k for the first spike turn on Haiku. Still to check against `/context`.
- **Title:** `ai-title.aiTitle` (and `custom-title`) beats the first message.
- **`cwd` changes within a session** when Claude `cd`s (seen: `node_modules\...`, `apps\gateway\src`). Take the project from the first entry, or the `cwd` on the first `user` entry.
- **Drive letter case varies** (`C:\` and `c:\` for the same folder). Normalise to upper case.
- `entrypoint` seen: `claude-vscode`, `claude-desktop`, and `cli` for sessions Switchboard starts.
- **Skip** `*.orphaned-*.jsonl` and `*.jsonl.superseded-*`.
- Subagent transcripts are in `<session>/subagents/`.
- **Retention:** desktop and Cowork transcripts are kept past `cleanupPeriodDays` by default. The deletion runs silently at session start.

## node-pty notes

- `pty.kill()` sometimes throws `Error: AttachConsole failed` from `conpty_console_list_agent.js` (a child process). Catch it, and keep it from reaching the server's error handler.
- Dispose the pty after `onExit`. A pty left alive keeps the Node process running.

## Memory, for the README

Measured on this machine with `Get-CimInstance Win32_Process`:
- Each `claude.exe` session process: about 150–300 MB.
- The Claude desktop app's own processes (excluding sessions): about 2 GB in total.

Idle shutdown and the live-session cap are the main levers, as planned.

## M3: hooks in use (2026-12-04, Claude Code 2.1.336)

- Switchboard writes `~/.switchboard/hooks-settings.json` at startup and passes it with `--settings`. The user's own settings files are never touched.
- Every hook is `type: "http"`, posting to `http://127.0.0.1:<port>/hooks`. The token is `Authorization: Bearer $SB_HOOK_TOKEN` with `allowedEnvVars`; the value is only in the child's environment, never on disk.
- `/hooks` accepts only that token. The browser cookie and the UI token are refused there, and the hook token is refused everywhere else.
- Turn state comes from hooks: `UserPromptSubmit`/`PreToolUse`/`PostToolUse` mean running; `Stop`/`StopFailure` mean waiting. The screen still decides terminal questions, and wins if hooks go quiet for 8 s (Esc interrupt).
- `PermissionRequest` is held for up to 290 s (hook timeout 300 s).
  - Tested live: Allow from the card ran the command; Deny didn't; Esc in the terminal first closed the hook connection, removed the card, and a late click got 410.
- `permission_suggestions` for `mkdir` in a project folder was `addDirectories` (that folder) plus `setMode: acceptEdits`, not an `addRules`.
  - "Always allow" sends only `addRules` (allow) and `addDirectories`, each with `destination: "session"`, so nothing is saved to settings files.
  - Mode switches are left out. With no usable suggestion, the button is hidden.
- The question text for notifications prefers the line ending in "?" ("Is this a project you created or one you trust?").
