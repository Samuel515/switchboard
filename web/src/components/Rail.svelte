<script lang="ts">
  import type { Project, Status } from "../lib/api";
  import { ago, base, parent } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import { live, projectState } from "../lib/live.svelte";

  const liveCount = $derived(Object.keys(live.byId).length);

  let { projects, status, active, onsearch }: { projects: Project[]; status: Status | null; active: string | null; onsearch: () => void } = $props();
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

  <div class="section">
    <div class="label">Projects</div>
    <ul>
      {#each projects as p (p.key)}
        {@const st = projectState(p.key)}
        <li>
          <button class:active={p.key === active} onclick={() => go.project(p.key)} title={p.path}>
            <span class="glyph" data-st={st} aria-label={st === "running" ? "Running" : st === "waiting" ? "Waiting for you" : "Not live"}>{st === "running" ? "●" : st === "waiting" ? "◐" : "○"}</span>
            <span class="name">{base(p.path)}</span>
            <span class="when mono">{ago(p.last_at)}</span>
          </button>
          <div class="path mono">{parent(p.path)}</div>
        </li>
      {/each}
    </ul>
  </div>

  <footer>
    {#if liveCount}<div class="mono muted">{liveCount} live {liveCount === 1 ? "session" : "sessions"}</div>{/if}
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
  .section {
    padding: 14px 6px 8px;
    overflow-y: auto;
    flex: 1;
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
  li button {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 5px 8px 0;
    border-radius: var(--r-control);
    text-align: left;
  }
  li button:hover,
  li button.active {
    background: var(--raised);
  }
  li button.active .name {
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
  footer {
    border-top: 1px solid var(--border);
    padding: 10px 12px;
    font-size: 11.5px;
    color: var(--faint);
    display: grid;
    gap: 4px;
  }
</style>
