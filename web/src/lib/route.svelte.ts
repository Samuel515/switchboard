// Hash routes: #/w workspace, #/p/<project key>, #/g/<group id>, #/s/<session id>[/<message uuid>].
export type Route = { kind: "home" } | { kind: "workspace" } | { kind: "usage" } | { kind: "settings" } | { kind: "project"; key: string } | { kind: "group"; id: string } | { kind: "session"; id: string; uuid?: string };

function parse(): Route {
  const h = location.hash.replace(/^#\/?/, "");
  const [kind, a, b] = h.split("/").map(decodeURIComponent);
  if (kind === "w") return { kind: "workspace" };
  if (kind === "usage") return { kind: "usage" };
  if (kind === "settings") return { kind: "settings" };
  if (kind === "p" && a) return { kind: "project", key: a };
  if (kind === "g" && a) return { kind: "group", id: a };
  if (kind === "s" && a) return { kind: "session", id: a, uuid: b || undefined };
  return { kind: "home" };
}

export const route = $state<{ current: Route }>({ current: parse() });
addEventListener("hashchange", () => (route.current = parse()));

export const go = {
  workspace: () => (location.hash = "#/w"),
  usage: () => (location.hash = "#/usage"),
  settings: () => (location.hash = "#/settings"),
  project: (key: string) => (location.hash = `#/p/${encodeURIComponent(key)}`),
  group: (id: string) => (location.hash = `#/g/${encodeURIComponent(id)}`),
  session: (id: string, uuid?: string) => (location.hash = `#/s/${id}${uuid ? "/" + uuid : ""}`),
};
