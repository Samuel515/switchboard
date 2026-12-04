import type { Group, Project } from "./api";

export type SidebarItem = { kind: "project"; p: Project } | { kind: "group"; g: Group };

const last = (i: SidebarItem) => (i.kind === "project" ? i.p.last_at : i.g.last_at) ?? "";

/** Sidebar order: named sections A–Z, then the rest under "Projects"; most recent first within each. */
export function sections(projects: Project[], groups: Group[]): [string, SidebarItem[]][] {
  const m = new Map<string, SidebarItem[]>();
  const add = (name: string, i: SidebarItem) => (m.get(name) ?? m.set(name, []).get(name)!).push(i);
  for (const g of groups) add(g.section || "", { kind: "group", g });
  for (const p of projects) if (!p.hidden) add(p.section || "", { kind: "project", p });
  for (const list of m.values()) list.sort((a, b) => (last(b) > last(a) ? 1 : -1));
  const named = [...m.entries()].filter(([n]) => n).sort(([a], [b]) => a.localeCompare(b));
  const rest = m.get("");
  return [...named, ...(rest ? [["", rest] as [string, SidebarItem[]]] : [])];
}

/** The items Ctrl+1…9 jump to, in sidebar order. */
export const ordered = (projects: Project[], groups: Group[]) => sections(projects, groups).flatMap(([, items]) => items);
