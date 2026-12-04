import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Index } from "../server/indexer.js";
import { Workspace, WorkspaceError } from "../server/workspace.js";
import { loadConfig, type Config } from "../server/config.js";
import { projectKey } from "../server/jsonl.js";
import type { LiveInfo, LiveManager } from "../server/live.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sb-ws-"));
process.env.SWITCHBOARD_HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.SWITCHBOARD_HOME, { recursive: true });

const web = path.join(tmp, "web");
const api = path.join(tmp, "api");
fs.mkdirSync(web, { recursive: true });
fs.mkdirSync(api, { recursive: true });

function transcript(root: string, id: string, cwd: string, ts: string, text: string) {
  const dir = path.join(root, "projects", "p-" + path.basename(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const line = (o: object) => JSON.stringify(o) + "\n";
  fs.writeFileSync(
    path.join(dir, `${id}.jsonl`),
    line({ parentUuid: null, isSidechain: false, type: "user", message: { role: "user", content: text }, uuid: id + "-u", timestamp: ts, cwd, sessionId: id }) +
      line({ parentUuid: id + "-u", isSidechain: false, type: "assistant", message: { id: "m" + id, role: "assistant", model: "x", content: [{ type: "text", text: "ok " + text }] }, uuid: id + "-a", timestamp: ts, cwd, sessionId: id }),
  );
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

let config: Config;
let live: LiveInfo[];
let ws: Workspace;

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(tmp, "claude-"));
  // Fresh config per test: the workspace saves to disk.
  process.env.SWITCHBOARD_HOME = root;
  transcript(root, ID(1), web, hoursAgo(2), "recent web work");
  transcript(root, ID(2), web, hoursAgo(72), "old web work");
  transcript(root, ID(3), api, hoursAgo(80), "old api work");
  const index = new Index(path.join(root, "index.db"));
  index.scan(path.join(root, "projects"));
  config = loadConfig();
  live = [];
  ws = new Workspace(config, index, { list: () => live } as unknown as LiveManager);
});

describe("aliases", () => {
  it("routes @alias to a project or a group", () => {
    ws.setMeta(projectKey(web), { alias: "web" });
    const g = ws.saveGroup({ name: "All", alias: "@All", primary: web, dirs: [api] });
    expect(g.alias).toBe("all");
    expect(ws.parseAlias("@web fix the header")).toEqual({ target: { kind: "project", key: projectKey(web) }, rest: "fix the header" });
    expect(ws.parseAlias("@ALL ship it\nnow")?.target).toEqual({ kind: "group", id: g.id });
    expect(ws.parseAlias("@nobody hi")).toBeNull();
    expect(ws.parseAlias("email me@web please")).toBeNull();
  });

  it("refuses duplicate or malformed aliases", () => {
    ws.setMeta(projectKey(web), { alias: "web" });
    expect(() => ws.setMeta(projectKey(api), { alias: "web" })).toThrow(WorkspaceError);
    expect(() => ws.saveGroup({ name: "x", alias: "web", primary: web, dirs: [api] })).toThrow(WorkspaceError);
    expect(() => ws.setMeta(projectKey(api), { alias: "has space" })).toThrow(WorkspaceError);
    ws.setMeta(projectKey(web), { alias: "web" }); // re-saving your own alias is fine
  });
});

describe("routing", () => {
  it("prefers a live session, then a recent one, then a new one", () => {
    const key = projectKey(web);
    live = [{ id: ID(9), key, state: "running", lastActivity: 1 } as LiveInfo, { id: ID(8), key, state: "idle", lastActivity: 2 } as LiveInfo];
    expect(ws.plan({ kind: "project", key })).toEqual({ kind: "live", id: ID(8) }); // idle beats running
    live = [];
    expect(ws.plan({ kind: "project", key })).toEqual({ kind: "resume", id: ID(1) });
    expect(ws.plan({ kind: "project", key: projectKey(api) })).toEqual({ kind: "new", cwd: path.resolve(api).replace(/^[a-z]:/, (d) => d.toUpperCase()), addDirs: [] });
  });

  it("starts group sessions in the primary folder with the others added", () => {
    const g = ws.saveGroup({ name: "Both", primary: web, dirs: [api, web] });
    expect(g.dirs).toHaveLength(1); // the primary isn't repeated
    const p = ws.plan({ kind: "group", id: g.id });
    expect(p).toMatchObject({ kind: "new", addDirs: g.dirs, group: g.id });
    // A group session is listed under the group, not the primary folder.
    ws.markGroupSession(ID(1), g.id);
    expect(ws.plan({ kind: "group", id: g.id })).toEqual({ kind: "resume", id: ID(1) });
    expect(ws.projects().find((x) => x.key === projectKey(web))?.sessions).toBe(1);
    expect(ws.plan({ kind: "project", key: projectKey(web) }).kind).toBe("new"); // ID(2) is too old to resume
  });

  it("needs two real folders for a group", () => {
    expect(() => ws.saveGroup({ name: "x", primary: web, dirs: [] })).toThrow(WorkspaceError);
    expect(() => ws.saveGroup({ name: "x", primary: web, dirs: [path.join(tmp, "missing")] })).toThrow(WorkspaceError);
  });
});

describe("workspace timeline", () => {
  it("merges recent turns across sessions, oldest first, tagged by alias", () => {
    ws.setMeta(projectKey(web), { alias: "web" });
    const t = ws.timeline();
    expect(t.map((x) => x.turn.kind)).toEqual(["user", "assistant"]); // only the session from the last day
    expect(t[0]).toMatchObject({ sessionId: ID(1), tag: "web" });
  });
});

describe("manual folders", () => {
  it("adds a folder with no sessions as a project", () => {
    const empty = path.join(tmp, "empty");
    fs.mkdirSync(empty, { recursive: true });
    const p = ws.addFolder(`"${empty}"`);
    expect(p).toMatchObject({ sessions: 0, manual: true });
    expect(() => ws.addFolder(path.join(tmp, "nope"))).toThrow(WorkspaceError);
  });
});
