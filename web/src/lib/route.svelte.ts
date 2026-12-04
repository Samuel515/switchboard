// Hash routes: #/p/<project key>, #/s/<session id>[/<message uuid>].
export type Route = { kind: "home" } | { kind: "project"; key: string } | { kind: "session"; id: string; uuid?: string };

function parse(): Route {
  const h = location.hash.replace(/^#\/?/, "");
  const [kind, a, b] = h.split("/").map(decodeURIComponent);
  if (kind === "p" && a) return { kind: "project", key: a };
  if (kind === "s" && a) return { kind: "session", id: a, uuid: b || undefined };
  return { kind: "home" };
}

export const route = $state<{ current: Route }>({ current: parse() });
addEventListener("hashchange", () => (route.current = parse()));

export const go = {
  project: (key: string) => (location.hash = `#/p/${encodeURIComponent(key)}`),
  session: (id: string, uuid?: string) => (location.hash = `#/s/${id}${uuid ? "/" + uuid : ""}`),
};
