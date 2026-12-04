<script lang="ts">
  import { onMount } from "svelte";
  import { api, socket, type Group, type Project, type Session, type Status, type Target } from "./lib/api";
  import { route, go } from "./lib/route.svelte";
  import Rail from "./components/Rail.svelte";
  import SessionList from "./components/SessionList.svelte";
  import SessionView from "./components/SessionView.svelte";
  import Inspector from "./components/Inspector.svelte";
  import Search from "./components/Search.svelte";
  import CapPrompt from "./components/CapPrompt.svelte";
  import Workspace from "./components/Workspace.svelte";
  import Palette, { type Command } from "./components/Palette.svelte";
  import AddDialog from "./components/AddDialog.svelte";
  import UsagePage from "./components/UsagePage.svelte";
  import Shortcuts from "./components/Shortcuts.svelte";
  import { ordered } from "./lib/sidebar";
  import SettingsPage from "./components/SettingsPage.svelte";
  import { capPrompt, live } from "./lib/live.svelte";
  import "./lib/notify";

  let status = $state<Status | null>(null);
  let projects = $state<Project[]>([]);
  let groups = $state<Group[]>([]);
  let sessions = $state<Session[]>([]);
  let current = $state<Session | null>(null);
  let currentGroup = $state<string | null>(null);
  let files = $state<string[]>([]);
  let prompts = $state<string[]>([]);
  let searchOpen = $state(false);
  let paletteOpen = $state(false);
  let addOpen = $state(false);
  let keysOpen = $state(false);
  let inspector = $state(true);
  let version = $state(0); // bumps when the index reports changes
  let changed = $state<string[]>([]);
  let error = $state<string | null>(null);

  // Where workspace messages go: the last project or group you used, kept across reloads.
  let target = $state<Target | null>(readTarget());
  function readTarget(): Target | null {
    try {
      return JSON.parse(localStorage.getItem("sb-target") ?? "null");
    } catch {
      return null;
    }
  }
  $effect(() => {
    try {
      localStorage.setItem("sb-target", JSON.stringify(target));
    } catch {}
  });

  // What the sidebar highlights and the session list shows.
  const scope = $derived.by((): Target | null => {
    const r = route.current;
    if (r.kind === "project") return { kind: "project", key: r.key };
    if (r.kind === "group") return { kind: "group", id: r.id };
    if (r.kind === "session") return currentGroup ? { kind: "group", id: currentGroup } : current ? { kind: "project", key: current.project_key } : null;
    return null;
  });
  const active = $derived(route.current.kind === "usage" || route.current.kind === "settings" ? route.current.kind : route.current.kind === "workspace" || route.current.kind === "home" ? "workspace" : scope ? (scope.kind === "group" ? scope.id : scope.key) : null);
  const project = $derived(scope?.kind === "project" ? (projects.find((p) => p.key === scope.key) ?? null) : null);
  const group = $derived(scope?.kind === "group" ? (groups.find((g) => g.id === scope.id) ?? null) : null);
  const sections = $derived([...new Set([...projects.map((p) => p.section), ...groups.map((g) => g.section)].filter((s): s is string => !!s))].sort());

  // Forget a target that's been deleted or hidden.
  $effect(() => {
    const t = target;
    if (!t || (!projects.length && !groups.length)) return;
    const exists = t.kind === "group" ? groups.some((g) => g.id === t.id) : projects.some((p) => p.key === t.key && !p.hidden);
    if (!exists) target = null;
  });

  // Visiting a project or group makes it the workspace target.
  $effect(() => {
    const r = route.current;
    if (r.kind === "project") target = { kind: "project", key: r.key };
    if (r.kind === "group") target = { kind: "group", id: r.id };
  });

  async function loadAll() {
    try {
      [projects, groups] = await Promise.all([api.projects(), api.groups()]);
      error = null;
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $effect(() => {
    const s = scope;
    void version;
    if (!s) return;
    api.sessions(s.kind === "group" ? { group: s.id } : { project: s.key }).then((x) => (sessions = x)).catch(() => {});
  });

  onMount(() => {
    api.status().then((s) => (status = s));
    loadAll();
    socket.on((m) => {
      if (m.type === "status") status = status ? { ...status, ...(m as object) } : status;
      if (m.type === "sessions-changed") {
        changed = (m.ids as string[]) ?? [];
        version++;
        loadAll();
      }
    });
  });

  const commands = $derived.by((): Command[] => {
    const c: Command[] = [
      { id: "ws", label: "Open workspace", run: go.workspace },
      { id: "search", label: "Search all sessions", hint: "Ctrl+Shift+F", run: () => (searchOpen = true) },
      { id: "add", label: "Add folder or group", run: () => (addOpen = true) },
      { id: "usage", label: "Usage", run: go.usage },
      { id: "settings", label: "Settings", run: go.settings },
      { id: "keys", label: "Keyboard shortcuts", hint: "?", run: () => (keysOpen = true) },
      { id: "inspector", label: "Toggle inspector", hint: "Ctrl+.", run: () => (inspector = !inspector) },
    ];
    if (route.current.kind === "session" && live.byId[route.current.id])
      c.push({ id: "term", label: "Toggle terminal", hint: "Ctrl+`", run: () => dispatchEvent(new CustomEvent("sb-terminal")) });
    if (project) c.push({ id: "new", label: `New session in ${project.path.split(/[\\/]/).pop()}`, run: () => api.newSession({ cwd: project.path }).then((l) => go.session(l.id)) });
    if (group) c.push({ id: "newg", label: `New session in ${group.name}`, run: () => api.newSession({ group: group.id }).then((l) => go.session(l.id)) });
    return c;
  });

  const typing = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable || !!el.closest(".xterm"));
  };

  function onKey(e: KeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
      const item = ordered(projects, groups)[Number(e.key) - 1];
      if (item) {
        e.preventDefault();
        item.kind === "project" ? go.project(item.p.key) : go.group(item.g.id);
      }
      return;
    }
    if (e.key === "?" && !mod && !typing(e)) {
      e.preventDefault();
      keysOpen = true;
      return;
    }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      paletteOpen = !paletteOpen;
    } else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      searchOpen = true;
    } else if (mod && e.key === ".") {
      e.preventDefault();
      inspector = !inspector;
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && route.current.kind === "session") {
      e.preventDefault();
      const i = sessions.findIndex((s) => s.id === current?.id);
      const next = sessions[i + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) go.session(next.id);
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="shell" class:no-inspector={!inspector || route.current.kind !== "session"}>
  <Rail {projects} {groups} {status} {active} onsearch={() => (searchOpen = true)} onadd={() => (addOpen = true)} />

  <main>
    {#if error}
      <div class="empty"><p>{error}</p></div>
    {:else if route.current.kind === "session"}
      {#key route.current.id}
        <SessionView id={route.current.id} uuid={route.current.uuid} {version} {changed} onload={(s, f, g, ps) => ((current = s), (files = f), (currentGroup = g), (prompts = ps))} />
      {/key}
    {:else if route.current.kind === "usage"}
      <UsagePage />
    {:else if route.current.kind === "settings"}
      <SettingsPage />
    {:else if route.current.kind === "workspace" || route.current.kind === "home"}
      <Workspace {projects} {groups} bind:target />
    {:else if project}
      {#key project.key}
        <SessionList scope={{ kind: "project", project }} {sessions} {sections} onchanged={loadAll} />
      {/key}
    {:else if group}
      {#key group.id}
        <SessionList scope={{ kind: "group", group }} {sessions} {sections} onchanged={loadAll} />
      {/key}
    {:else if status?.indexing}
      <div class="empty"><p class="muted">Reading your Claude Code sessions… {status.done}/{status.total}</p></div>
    {:else}
      <div class="empty">
        <p>Not found.</p>
        <p class="muted">It may have been removed. <button class="link" onclick={go.workspace}>Back to the workspace</button></p>
      </div>
    {/if}
  </main>

  {#if inspector && route.current.kind === "session" && current}
    <Inspector session={current} {files} group={currentGroup} {prompts} />
  {/if}
</div>

{#if capPrompt.current}
  <CapPrompt />
{/if}

{#if searchOpen}
  <Search {projects} onclose={() => (searchOpen = false)} />
{/if}

{#if paletteOpen}
  <Palette
    {projects}
    {groups}
    {commands}
    onproject={(p) => (route.current.kind === "workspace" || route.current.kind === "home" ? (target = { kind: "project", key: p.key }) : go.project(p.key))}
    ongroup={(g) => (route.current.kind === "workspace" || route.current.kind === "home" ? (target = { kind: "group", id: g.id }) : go.group(g.id))}
    onsession={(s) => go.session(s.id)}
    onclose={() => (paletteOpen = false)}
  />
{/if}

{#if keysOpen}
  <Shortcuts onclose={() => (keysOpen = false)} />
{/if}

{#if addOpen}
  <AddDialog {projects} {sections} onclose={() => (addOpen = false)} onchanged={loadAll} />
{/if}

<style>
  .shell {
    display: grid;
    grid-template-columns: 256px minmax(0, 1fr) 280px;
    height: 100%;
  }
  .shell.no-inspector {
    grid-template-columns: 256px minmax(0, 1fr);
  }
  main {
    min-width: 0;
    height: 100%;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .empty {
    margin: auto;
    max-width: 440px;
    text-align: center;
    padding: 24px;
  }
  .empty p {
    margin: 0 0 6px;
  }
  .link {
    text-decoration: underline;
    color: var(--muted);
  }
</style>
