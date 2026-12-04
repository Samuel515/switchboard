<script lang="ts">
  import type { Project, Session } from "../lib/api";
  import { ago, base, model, tokens } from "../lib/format";
  import { go } from "../lib/route.svelte";

  let { project, sessions }: { project: Project; sessions: Session[] } = $props();
  let filter = $state("");
  const shown = $derived(filter.trim() ? sessions.filter((s) => s.title.toLowerCase().includes(filter.trim().toLowerCase())) : sessions);
</script>

<div class="head">
  <div>
    <h1>{base(project.path)}</h1>
    <div class="mono faint">{project.path}</div>
  </div>
  <input placeholder="Filter sessions" bind:value={filter} aria-label="Filter sessions" />
</div>

<div class="table" role="table" aria-label="Sessions">
  <div class="row th" role="row">
    <span role="columnheader">Session</span>
    <span role="columnheader">Last active</span>
    <span role="columnheader" class="num">Prompts</span>
    <span role="columnheader" class="num">Output</span>
    <span role="columnheader">Model</span>
  </div>
  {#each shown as s (s.id)}
    <button class="row" role="row" onclick={() => go.session(s.id)}>
      <span class="title" role="cell">
        {s.title}
        {#if s.git_branch && s.git_branch !== "HEAD"}<span class="branch mono">{s.git_branch}</span>{/if}
      </span>
      <span class="mono muted" role="cell" title={s.last_at ?? ""}>{ago(s.last_at)}</span>
      <span class="mono muted num" role="cell">{s.prompts}</span>
      <span class="mono muted num" role="cell">{tokens(s.output_tokens)}</span>
      <span class="mono faint" role="cell">{model(s.model)}</span>
    </button>
  {:else}
    <p class="none muted">{filter ? "No sessions match." : "No sessions yet in this project."}</p>
  {/each}
</div>

<style>
  .head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    padding: 18px 24px 14px;
    border-bottom: 1px solid var(--border);
  }
  h1 {
    font-size: 16px;
    font-weight: 600;
    margin: 0 0 3px;
  }
  input {
    width: 220px;
  }
  .table {
    overflow-y: auto;
    flex: 1;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 96px 72px 72px 120px;
    gap: 12px;
    align-items: baseline;
    width: 100%;
    padding: 8px 24px;
    border-bottom: 1px solid var(--border);
    text-align: left;
  }
  button.row:hover {
    background: var(--surface);
  }
  .th {
    position: sticky;
    top: 0;
    background: var(--bg);
    font: 500 11px var(--mono);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .num {
    text-align: right;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .branch {
    font-size: 11px;
    color: var(--faint);
    margin-left: 8px;
  }
  .none {
    padding: 24px;
  }
</style>
