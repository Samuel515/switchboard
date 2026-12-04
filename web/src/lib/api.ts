export type Project = { key: string; path: string; sessions: number; last_at: string | null; output_tokens: number; manual: boolean; alias?: string; section?: string; hidden?: boolean; askOff?: boolean };

export type Group = { id: string; name: string; alias?: string; primary: string; dirs: string[]; section?: string; sessions: number; last_at: string | null };

export type Target = { kind: "project"; key: string } | { kind: "group"; id: string };

export type TimelineItem = { sessionId: string; title: string; tag: string; target: Target; project: string; turn: Turn };

export type Session = {
  id: string;
  project: string;
  project_key: string;
  title: string;
  started_at: string | null;
  last_at: string | null;
  prompts: number;
  replies: number;
  model: string | null;
  git_branch: string | null;
  entrypoint: string | null;
  output_tokens: number;
  context_tokens: number;
  has_edits: number;
};

export type ToolView = {
  id: string;
  name: string;
  summary: string;
  input: Record<string, unknown>;
  stat?: { add: number; del: number };
  result?: { text: string; isError: boolean; truncated: boolean; images: number };
};

export type Part = { t: "text"; text: string } | { t: "thinking"; text: string } | { t: "tool"; tool: ToolView };

export type Turn =
  | { kind: "user"; uuid: string; ts: string; text: string; images: number; command?: { name: string; args: string } }
  | { kind: "assistant"; uuid: string; ts: string; model?: string; parts: Part[]; context?: number }
  | { kind: "event"; uuid: string; ts: string; text: string };

export type LiveState = "starting" | "running" | "idle" | "needs-you" | "exited";

export type PendingPermission = { reqId: string; sessionId: string; tool: string; summary: string; input: Record<string, unknown>; always?: string; at: number };

export type LiveInfo = {
  id: string;
  cwd: string;
  key: string;
  pid: number;
  state: LiveState;
  mode?: string;
  question?: string;
  startedAt: number;
  lastActivity: number;
  queued: number;
  permission?: PendingPermission;
  notice?: string;
  error?: string;
  group?: string;
  rss?: number;
};

export type Page = { session: Session; files: string[]; total: number; start: number; focus?: string; turns: Turn[]; live: LiveInfo | null; group: string | null };

/** A refused live action: "elsewhere" and "cap" can be retried after the user decides. */
export class ApiError extends Error {
  constructor(
    message: string,
    public code?: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}

export type Hit = { session_id: string; uuid: string; ts: string; role: string; snippet: string; title: string; project: string; project_key: string; last_at: string };

export type Status = { indexing: boolean; done: number; total: number; retention: { days: number; isDefault: boolean }; projectsDir: string; dataDir: string; rss?: number; claude?: { source: string; version: string | null } | null };

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    let code: string | undefined;
    let detail: unknown;
    try {
      const j = await r.json();
      msg = j.error ?? msg;
      code = j.code;
      detail = j.detail;
    } catch {}
    throw new ApiError(msg, code, detail);
  }
  return r.json() as Promise<T>;
}
const get = <T>(url: string) => request<T>("GET", url);
const post = <T>(url: string, body: unknown = {}) => request<T>("POST", url, body);

const qs = (o: Record<string, string | number | undefined | boolean>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, String(v === true ? 1 : v)])).toString();

export const api = {
  status: () => get<Status>("/api/status"),
  projects: () => get<Project[]>("/api/projects"),
  sessions: (o: { project?: string; group?: string }) => get<Session[]>(`/api/sessions?${qs(o)}`),
  groups: () => get<Group[]>("/api/groups"),
  addFolder: (path: string) => post<Project>("/api/projects/add", { path }),
  setMeta: (key: string, meta: { alias?: string; section?: string; hidden?: boolean }) => post<{ ok: true }>("/api/projects/meta", { key, ...meta }),
  saveGroup: (g: { id?: string; name: string; alias?: string; primary: string; dirs: string[]; section?: string }) => post<Group>("/api/groups", g),
  deleteGroup: (id: string) => request<{ ok: true }>("DELETE", `/api/groups/${id}`),
  timeline: () => get<TimelineItem[]>("/api/timeline"),
  plan: (target: Target) => post<{ kind: "live" | "resume" | "new"; id?: string; title?: string }>("/api/route/plan", { target }),
  route: (text: string, target: Target | undefined, force = false) => post<{ id: string; action: "live" | "resume" | "new"; target: Target }>("/api/route", { text, target, force }),
  page: (id: string, o: { before?: number; around?: string } = {}) => get<Page>(`/api/sessions/${id}?${qs(o)}`),
  tool: (id: string, tool: string) => get<{ text: string }>(`/api/sessions/${id}/tools/${tool}`),
  search: (o: { q: string; project?: string; session?: string; edits?: boolean }) => get<Hit[]>(`/api/search?${qs(o)}`),
  live: () => get<{ list: LiveInfo[]; claude: { path: string; source: string; version?: string } | null; config: { idleMinutes: number; maxLive: number } }>("/api/live"),
  newSession: (o: { cwd?: string; group?: string }) => post<LiveInfo>("/api/sessions/new", o),
  resume: (id: string, force = false) => post<LiveInfo>(`/api/sessions/${id}/resume`, { force }),
  send: (id: string, text: string, force = false) => post<LiveInfo>(`/api/sessions/${id}/send`, { text, force }),
  permission: (id: string, reqId: string, decision: "allow" | "always" | "deny") => post<{ ok: true }>(`/api/sessions/${id}/permission`, { reqId, decision }),
  stop: (id: string, force = false) => post<{ stopped?: boolean; stopping?: boolean }>(`/api/sessions/${id}/stop`, { force }),
  command: (id: string, command: string, force = false) => post<LiveInfo>(`/api/sessions/${id}/command`, { command, force }),
  draft: (key: string) => get<{ text: string }>(`/api/drafts/${encodeURIComponent(key)}`).then((r) => r.text),
  saveDraft: (key: string, text: string) => request<{ ok: true }>("PUT", `/api/drafts/${encodeURIComponent(key)}`, { text }),
  async attach(project: string, file: File) {
    const r = await fetch(`/api/attachments?${qs({ project, name: file.name })}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: file });
    const j = await r.json();
    if (!r.ok) throw new ApiError(j.error ?? "Upload failed");
    return j as { path: string; name: string; size: number; kind: "image" | "pdf" | "docx" | "text" | "other" };
  },
  convert: (path: string) => post<{ path: string; chars: number; tokens: number; pages?: number; warning?: string }>("/api/attachments/convert", { path }),
  settings: () => get<Settings>("/api/settings"),
  saveSettings: (patch: Partial<Settings>) => post<{ ok: true }>("/api/settings", patch),
  setAskOff: (key: string, askOff: boolean) => post<{ ok: true }>("/api/projects/ask", { key, askOff }),
  usage: (days = 30) => get<Usage>(`/api/usage?days=${days}`),
  tips: () => get<Tip[]>("/api/tips"),
};

export type Settings = {
  idleMinutes: number;
  maxLive: number;
  resumeWithinHours: number;
  askDontGuess: boolean;
  askText: string;
  defaultAskText: string;
  mutedChecks: string[];
  tips: boolean;
  dismissedTips: string[];
  contextWindows: Record<string, number>;
};

type Totals = { output: number; input: number; cached: number };
export type Usage = {
  byDay: (Totals & { day: string; replies: number })[];
  byProject: (Totals & { key: string; path: string | null; sessions: number })[];
  bySession: (Totals & { id: string; title: string | null; project: string | null })[];
};

export type Tip = { id: string; when: { key: string; op: string; value: string }[]; text: string };

type Msg = { type: string; [k: string]: unknown };

/** One WebSocket for server pushes (index, live state, terminal output) and terminal input. Reconnects. */
export const socket = (() => {
  const handlers = new Set<(m: Msg) => void>();
  const onOpen = new Set<() => void>();
  let ws: WebSocket | null = null;
  let delay = 500;
  const open = () => {
    ws = new WebSocket(`ws://${location.host}/ws`);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data) as Msg;
      for (const h of handlers) h(m);
    };
    ws.onopen = () => {
      delay = 500;
      for (const f of onOpen) f();
    };
    ws.onclose = () => setTimeout(open, (delay = Math.min(delay * 2, 8000)));
  };
  open();
  return {
    on(h: (m: Msg) => void) {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    /** Runs now if connected, and again after every reconnect. */
    onOpen(f: () => void) {
      onOpen.add(f);
      if (ws?.readyState === WebSocket.OPEN) f();
      return () => onOpen.delete(f);
    },
    send(m: object) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    },
  };
})();
