# Switchboard

A local browser workspace for your Claude Code sessions. See every project and session on your machine in one place, search all of them, and keep several live sessions running side by side without juggling terminal windows.

It runs the real `claude` CLI under your own login. Nothing leaves your computer.

![Workspace](https://raw.githubusercontent.com/Samuel515/switchboard/main/docs/screenshots/workspace.png)

## Install

You need Node 20+ and Claude Code installed and signed in.

```sh
npx @devsamc/switchboard
```

Or from source:

```sh
git clone https://github.com/Samuel515/switchboard.git
cd switchboard
npm install
npm run build
npm start
```

It opens in your browser at `http://127.0.0.1:4317`. Options: `--port <n>`, `--no-open`.

Windows is the main target and the one tested most. macOS and Linux should work but haven't had much use yet.

## What it does

- **Every session, by project.** Reads the transcripts Claude Code already keeps and lists them by folder, newest first. Give projects short aliases and sort them into sections.
- **Readable transcripts.** Each prompt and its reply as one turn, with tool calls folded into single lines. Edits open as diffs.
- **Live sessions.** Resume or start a session and type in the browser. The real terminal is one key away (`` Ctrl ` ``). Permission prompts show up as cards you can answer from the page.
- **Workspace.** One box for everything. Start a message with `@web` or `@api` and it goes to that project: the live session if there is one, otherwise the latest session from the last day, otherwise a new one.
- **Groups.** Several folders in one session, e.g. a frontend and its API.
- **Search.** Full text over every prompt and reply (`Ctrl Shift F`).
- **Usage.** Tokens per day, per project and per session, from your transcripts.
- **Attachments.** Drop in images, PDFs or Word files. Documents are turned into text before they're sent.
- **"Ask, don't guess."** Optionally adds a line to the system prompt of sessions it starts, asking Claude to ask questions instead of assuming. On by default, can be turned off per project.

![Session](https://raw.githubusercontent.com/Samuel515/switchboard/main/docs/screenshots/session.png)

![Search](https://raw.githubusercontent.com/Samuel515/switchboard/main/docs/screenshots/search.png)

## Keyboard

| Keys | |
| --- | --- |
| `Ctrl K` | Command palette |
| `Ctrl Shift F` | Search every session |
| `Ctrl F` | Find in this session |
| `Ctrl Enter` | Send |
| `Ctrl 1` … `9` | Jump to a sidebar item |
| `Alt ↑` / `↓` | Previous or next session in this project |
| `` Ctrl ` `` | Show or hide the terminal |
| `Ctrl .` | Show or hide the session panel |
| `?` | All shortcuts |

## Security

- Listens on `127.0.0.1` only.
- The browser gets in with a per-install token, swapped for an HttpOnly cookie on first load. Requests with the wrong Host or Origin are refused, WebSockets included.
- Sessions report back to Switchboard through Claude Code hooks, which carry a separate token.
- Switchboard never answers a trust or permission prompt for you. "Always allow" only ever applies to the current session.
- It doesn't read or store your Claude credentials. Sessions run under your normal `claude` login.

## Where things live

- `~/.switchboard/`: settings (`config.json`), the search index (`index.db`), drafts, attachments and logs. Delete it to start fresh; your sessions aren't touched.
- Sessions themselves stay where Claude Code keeps them (`~/.claude/projects`). Switchboard reads them and never edits them. Claude Code deletes them after 30 days by default; raise `cleanupPeriodDays` in its settings to keep more.

Set `SWITCHBOARD_HOME` to keep Switchboard's data somewhere else.

## Another account

Switchboard uses whatever account `claude` is signed in to. To use a different one without signing out elsewhere, give it its own Claude Code folder (PowerShell):

```powershell
$env:CLAUDE_CONFIG_DIR = "$HOME\.claude-personal"
$env:SWITCHBOARD_HOME = "$HOME\.switchboard-personal"
claude            # sign in once, then /exit
npx @devsamc/switchboard --port 4318
```

Sessions from each account stay separate.

## Memory

Each live session is a full `claude` process, roughly 150–300 MB. The sidebar footer shows the running total. Idle sessions are stopped after 20 minutes and at most 6 run at once; both are in Settings.

## Development

```sh
npm run build && npm run dev:server   # restarts on server changes; rebuild for UI changes
npm test                              # unit tests
npm run check                         # types
```

`SB_LIVE=1 npm test` also runs the tests that start a real `claude` session. They use your account.

## License

MIT
