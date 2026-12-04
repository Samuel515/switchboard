<script lang="ts">
  import type { Group, Project, Status } from "../lib/api";
  import { ago, base, parent } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import { groupState, live, projectState } from "../lib/live.svelte";

  let {
    projects,
    groups,
    status,
    active,
    onsearch,
    onadd,
  }: { projects: Project[]; groups: Group[]; status: Status | null; active: string | null; onsearch: () => void; onadd: () => void } = $props();

  const liveCount = $derived(Object.keys(live.byId).length);
  let showHidden = $state(false);

  type Item = { kind: "project"; p: Project } | { kind: "group"; g: Group };
  const last = (i: Item) => (i.kind === "project" ? i.p.last_at : i.g.last_at) ?? "";

  // Sections the user named, in first-use order, then everything else under "Projects".
  const sections = $derived.by(() => {
    const m = new Map<string, Item[]>();
    const add = (name: string, i: Item) => (m.get(name) ?? m.set(name, []).get(name)!).push(i);
    for (const g of groups) add(g.section || "", { kind: "group", g });
    for (const p of projects) if (!p.hidden) add(p.section || "", { kind: "project", p });
    for (const list of m.values()) list.sort((a, b) => (last(b) > last(a) ? 1 : -1));
    const named = [...m.entries()].filter(([n]) => n).sort(([a], [b]) => a.localeCompare(b));
    const rest = m.get("");
    return [...named, ...(rest ? [["", rest] as [string, Item[]]] : [])];
  });
  const hidden = $derived(projects.filter((p) => p.hidden));

  const glyph = (st: "running" | "waiting" | null) => (st === "running" ? "●" : st === "waiting" ? "◐" : "○");
  const glyphLabel = (st: "running" | "waiting" | null) => (st === "running" ? "Running" : st === "waiting" ? "Waiting for you" : "Not live");
</script>

<nav>
  <header>
    <span class="brand">Switchboard</span>
    <button class="search" onclick={onsearch} title="Search all sessions (Ctrl+Shift+F)">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
      <span>Search</span>
      <kbd>Ctrl ⇧ F</kbd>
    </button>
  </header>

  <div class="scroll">
    <button class="workspace" class:active={active === "workspace"} onclick={go.workspace}>
      <span class="glyph" aria-hidden="true">≡</span>
      <span class="name">Workspace</span>
      {#if liveCount}<span class="when mono">{liveCount} live</span>{/if}
    </button>

    {#each sections as [name, items] (name)}
      <div class="section">
        <div class="label">{name || "Projects"}</div>
        <ul>
          {#each items as i (i.kind === "project" ? i.p.key : i.g.id)}
            {#if i.kind === "project"}
              {@const st = projectState(i.p.key)}
              <li>
                <button class:active={i.p.key === active} onclick={() => go.project(i.p.key)} title={i.p.path}>
                  <span class="glyph" data-st={st} aria-label={glyphLabel(st)}>{glyph(st)}</span>
                  <span class="name">{base(i.p.path)}{#if i.p.alias}<span class="alias mono"> @{i.p.alias}</span>{/if}</span>
                  <span class="when mono">{ago(i.p.last_at)}</span>
                </button>
                <div class="path mono">{parent(i.p.path)}</div>
              </li>
            {:else}
              {@const st = groupState(i.g.id)}
              <li>
                <button class:active={i.g.id === active} onclick={() => go.group(i.g.id)} title={[i.g.primary, ...i.g.dirs].join("\n")}>
                  <span class="glyph group" data-st={st} aria-label={glyphLabel(st)}>{st ? glyph(st) : "▣"}</span>
                  <span class="name">{i.g.name}{#if i.g.alias}<span class="alias mono"> @{i.g.alias}</span>{/if}</span>
                  <span class="when mono">{ago(i.g.last_at)}</span>
                </button>
                <div class="path mono">{i.g.dirs.length + 1} folders</div>
              </li>
            {/if}
          {/each}
        </ul>
      </div>
    {/each}

    {#if hidden.length}
      <button class="hidden-toggle mono" onclick={() => (showHidden = !showHidden)} aria-expanded={showHidden}>
        {showHidden ? "▾" : "▸"} Hidden ({hidden.length})
      </button>
      {#if showHidden}
        <ul class="hidden-list">
          {#each hidden as p (p.key)}
            <li>
              <button class:active={p.key === active} onclick={() => go.project(p.key)} title={p.path}>
                <span class="glyph" aria-hidden="true">○</span>
                <span class="name">{base(p.path)}</span>
                <span class="when mono">{ago(p.last_at)}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}

    <button class="add mono" onclick={onadd}>+ Add folder or group</button>
  </div>

  <footer>
    <div class="links">
      <button class="mono" class:active={active === "usage"} onclick={go.usage}>Usage</button>
      <button class="mono" class:active={active === "settings"} onclick={go.settings}>Settings</button>
    </div>
    {#if status?.indexing}
      <div class="mono muted">Indexing {status.done}/{status.total}</div>
    {/if}
    {#if status}
      <div class="retention" title="Claude Code deletes transcripts older than this when a session starts. Sessions started in the Claude desktop app are kept by default.">
        Claude Code keeps sessions for {status.retention.days} days{status.retention.isDefault ? " (default)" : ""}.
      </div>
    {/if}
  </footer>
</nav>

<style>
  nav {
    border-right: 1px solid var(--border);
    background: var(--surface);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  header {
    padding: 12px 12px 10px;
    border-bottom: 1px solid var(--border);
  }
  .brand {
    display: block;
    font: 600 12px/1 var(--mono);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    margin-bottom: 12px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    color: var(--muted);
    background: var(--bg);
  }
  .search:hover {
    border-color: var(--border-strong);
    color: var(--text);
  }
  kbd {
    margin-left: auto;
    font: 10.5px var(--mono);
    color: var(--faint);
  }
  .scroll {
    overflow-y: auto;
    flex: 1;
    padding: 10px 6px 12px;
  }
  .section {
    padding-top: 14px;
  }
  .section > .label {
    padding: 0 8px 8px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    margin-bottom: 1px;
  }
  li button,
  .workspace {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 5px 8px 0;
    border-radius: var(--r-control);
    text-align: left;
  }
  .workspace {
    padding: 6px 8px;
  }
  li button:hover,
  li button.active,
  .workspace:hover,
  .workspace.active {
    background: var(--raised);
  }
  li button.active .name,
  .workspace.active .name {
    color: var(--text);
  }
  .glyph {
    color: var(--faint);
    font-size: 11px;
  }
  .glyph[data-st="running"] {
    color: var(--accent);
  }
  .glyph[data-st="waiting"] {
    color: var(--muted);
  }
  .name {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .alias {
    font-size: 11px;
    color: var(--faint);
    margin-left: 6px;
  }
  .when {
    font-size: 11px;
    color: var(--faint);
  }
  .path {
    font-size: 10.5px;
    color: var(--faint);
    padding: 0 8px 5px 28px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hidden-toggle,
  .add {
    display: block;
    width: 100%;
    text-align: left;
    font-size: 11px;
    color: var(--faint);
    padding: 10px 8px 4px;
  }
  .hidden-toggle:hover,
  .add:hover {
    color: var(--muted);
  }
  .hidden-list li button {
    padding-bottom: 5px;
  }
  .links {
    display: flex;
    gap: 12px;
    margin-bottom: 4px;
  }
  .links button {
    font-size: 11.5px;
    color: var(--muted);
  }
  .links button:hover,
  .links button.active {
    color: var(--text);
  }
  footer {
    border-top: 1px solid var(--border);
    padding: 10px 12px;
    font-size: 11.5px;
    color: var(--faint);
    display: grid;
    gap: 4px;
  }
</style>
