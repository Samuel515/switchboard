import { socket, type LiveInfo } from "./api";

/** Live sessions by id, kept current by the server. */
export const live = $state<{ byId: Record<string, LiveInfo> }>({ byId: {} });

socket.on((m) => {
  if (m.type !== "live") return;
  const next: Record<string, LiveInfo> = {};
  for (const l of m.list as LiveInfo[]) next[l.id] = l;
  live.byId = next;
});

/** Project-level glyph: running beats waiting beats live-idle. */
export function projectState(key: string): "running" | "waiting" | null {
  return stateOf((l) => l.key === key && !l.group);
}

export function groupState(id: string): "running" | "waiting" | null {
  return stateOf((l) => l.group === id);
}

function stateOf(match: (l: LiveInfo) => boolean): "running" | "waiting" | null {
  let waiting = false;
  for (const l of Object.values(live.byId)) {
    if (!match(l)) continue;
    if (l.state === "running" || l.state === "starting") return "running";
    waiting = true;
  }
  return waiting ? "waiting" : null;
}

export const STATE_LABEL: Record<string, string> = {
  starting: "starting",
  running: "running",
  idle: "waiting for you",
  "needs-you": "needs you in the terminal",
  exited: "stopped",
};

/** Shown when the live-session cap is reached: pick a waiting session to stop, then retry. */
export const capPrompt = $state<{ current: { message: string; idle: LiveInfo[]; retry: () => void } | null }>({ current: null });
