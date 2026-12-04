// Desktop notifications when a session needs you and this tab isn't in front.
import { socket, type LiveInfo } from "./api";
import { live } from "./live.svelte";
import { base } from "./format";
import { go } from "./route.svelte";

const enabled = () => typeof Notification !== "undefined" && Notification.permission === "granted";
const away = () => document.hidden || !document.hasFocus();

/** Ask once, from a click: browsers only allow the prompt after a user action. */
export function askForNotifications() {
  if (typeof Notification === "undefined" || Notification.permission !== "default") return;
  try {
    if (localStorage.getItem("sb-notify-asked")) return;
    localStorage.setItem("sb-notify-asked", "1");
  } catch {}
  Notification.requestPermission().catch(() => {});
}

function show(id: string, title: string, body: string) {
  if (!enabled() || !away()) return;
  const n = new Notification(title, { body, tag: id });
  n.onclick = () => {
    window.focus();
    go.session(id);
    n.close();
  };
}

const project = (l?: LiveInfo) => (l ? base(l.cwd) : "Claude");

socket.on((m) => {
  if (m.type !== "turn-done") return;
  const id = String(m.id);
  const l = live.byId[id];
  show(id, `${project(l)}: Claude finished`, m.error ? `The turn ended on an error: ${m.error}` : "Waiting for your next message.");
});

// Permission requests once each; terminal questions once per stretch of "needs you".
// A question waits a moment first: a permission request shows as one before its card arrives.
const notified = new Set<string>();
const asking = new Map<string, ReturnType<typeof setTimeout> | true>();
socket.on((m) => {
  if (m.type !== "live") return;
  const list = m.list as LiveInfo[];
  for (const l of list) {
    if (l.permission && !notified.has(l.permission.reqId)) {
      notified.add(l.permission.reqId);
      show(l.id, `${project(l)}: Claude needs permission`, `${l.permission.tool}: ${l.permission.summary}`);
    }
    if (l.state === "needs-you" && !asking.has(l.id)) {
      asking.set(
        l.id,
        setTimeout(() => {
          asking.set(l.id, true);
          const now = live.byId[l.id];
          if (now?.state === "needs-you" && !now.permission) show(l.id, `${project(l)}: Claude is asking something`, now.question ?? "Answer it in the terminal.");
        }, 1500),
      );
    }
  }
  for (const [id, t] of asking) {
    const l = list.find((x) => x.id === id);
    if (!l || l.state !== "needs-you") {
      if (t !== true) clearTimeout(t);
      asking.delete(id);
    }
  }
});
