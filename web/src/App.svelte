<script lang="ts">
  import { onMount } from "svelte";
  import { api, socket, type Project, type Session, type Status } from "./lib/api";
  import { route, go } from "./lib/route.svelte";
  import Rail from "./components/Rail.svelte";
  import SessionList from "./components/SessionList.svelte";
  import SessionView from "./components/SessionView.svelte";
  import Inspector from "./components/Inspector.svelte";
  import Search from "./components/Search.svelte";
  import CapPrompt from "./components/CapPrompt.svelte";
  import { capPrompt } from "./lib/live.svelte";
  import "./lib/notify";

  let status = $state<Status | null>(null);
  let projects = $state<Project[]>([]);
  let sessions = $state<Session[]>([]);
  let current = $state<Session | null>(null);
  let files = $state<string[]>([]);
  let searchOpen = $state(false);
  let inspector = $state(true);
  let version = $state(0); // bumps when the index reports changes
  let changed = $state<string[]>([]);
  let error = $state<string | null>(null);

  const projectKey = $derived(
    route.current.kind === "project" ? route.current.key : route.current.kind === "session" ? (current?.project_key ?? null) : (projects[0]?.key ?? null),
  );
  const project = $derived(projects.find((p) => p.key === projectKey) ?? null);

  async function loadProjects() {
    try {
      projects = await api.projects();
      error = null;
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $effect(() => {
    const key = projectKey;
    void version;
    if (key) api.sessions(key).then((s) => (sessions = s)).catch(() => {});
  });

  onMount(() => {
    api.status().then((s) => (status = s));
    loadProjects();
    socket.on((m) => {
      if (m.type === "status") status = status ? { ...status, ...(m as object) } : status;
      if (m.type === "sessions-changed") {
        changed = (m.ids as string[]) ?? [];
        version++;
        loadProjects();
      }
    });
  });

  function onKey(e: KeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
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
  <Rail {projects} {status} active={projectKey} onsearch={() => (searchOpen = true)} />

  <main>
    {#if error}
      <div class="empty"><p>{error}</p></div>
    {:else if route.current.kind === "session"}
      {#key route.current.id}
        <SessionView id={route.current.id} uuid={route.current.uuid} {version} {changed} onload={(s, f) => ((current = s), (files = f))} />
      {/key}
    {:else if project}
      <SessionList {project} {sessions} />
    {:else if status?.indexing}
      <div class="empty"><p class="muted">Reading your Claude Code sessions… {status.done}/{status.total}</p></div>
    {:else}
      <div class="empty">
        <p>No Claude Code sessions found.</p>
        <p class="muted">Switchboard reads them from <span class="mono">{status?.projectsDir}</span>. Start a session with Claude Code and it shows up here.</p>
      </div>
    {/if}
  </main>

  {#if inspector && route.current.kind === "session" && current}
    <Inspector session={current} {files} />
  {/if}
</div>

{#if capPrompt.current}
  <CapPrompt />
{/if}

{#if searchOpen}
  <Search {projects} onclose={() => (searchOpen = false)} />
{/if}

<style>
  .shell {
    display: grid;
    grid-template-columns: 232px minmax(0, 1fr) 248px;
    height: 100%;
  }
  .shell.no-inspector {
    grid-template-columns: 232px minmax(0, 1fr);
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
</style>
