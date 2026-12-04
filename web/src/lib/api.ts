export type Project = { key: string; path: string; sessions: number; last_at: string | null; output_tokens: number };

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

export type Page = { session: Session; files: string[]; total: number; start: number; focus?: string; turns: Turn[] };

export type Hit = { session_id: string; uuid: string; ts: string; role: string; snippet: string; title: string; project: string; project_key: string; last_at: string };

export type Status = { indexing: boolean; done: number; total: number; retention: { days: number; isDefault: boolean }; projectsDir: string; dataDir: string };

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { credentials: "same-origin" });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      msg = (await r.json()).error ?? msg;
    } catch {}
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

const qs = (o: Record<string, string | number | undefined | boolean>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, String(v === true ? 1 : v)])).toString();

export const api = {
  status: () => get<Status>("/api/status"),
  projects: () => get<Project[]>("/api/projects"),
  sessions: (project?: string) => get<Session[]>(`/api/sessions?${qs({ project })}`),
  page: (id: string, o: { before?: number; around?: string } = {}) => get<Page>(`/api/sessions/${id}?${qs(o)}`),
  tool: (id: string, tool: string) => get<{ text: string }>(`/api/sessions/${id}/tools/${tool}`),
  search: (o: { q: string; project?: string; session?: string; edits?: boolean }) => get<Hit[]>(`/api/search?${qs(o)}`),
};

/** Server pushes: index progress and changed sessions. Reconnects. */
export function connect(on: (msg: { type: string; [k: string]: unknown }) => void) {
  let delay = 500;
  const open = () => {
    const ws = new WebSocket(`ws://${location.host}/ws`);
    ws.onmessage = (e) => on(JSON.parse(e.data));
    ws.onopen = () => (delay = 500);
    ws.onclose = () => setTimeout(open, (delay = Math.min(delay * 2, 8000)));
  };
  open();
}
