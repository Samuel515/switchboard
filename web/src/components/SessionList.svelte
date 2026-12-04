<script lang="ts">
  import { api, ApiError, type LiveInfo, type Project, type Session } from "../lib/api";
  import { ago, base, model, tokens } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import { capPrompt, live, STATE_LABEL } from "../lib/live.svelte";
  import { askForNotifications } from "../lib/notify";

  let { project, sessions }: { project: Project; sessions: Session[] } = $props();
  let filter = $state("");
  let starting = $state(false);
  let error = $state<string | null>(null);

  // Live sessions with no transcript yet (no prompt sent) aren't in the index.
  const fresh = $derived(Object.values(live.byId).filter((l) => l.key === project.key && !sessions.some((s) => s.id === l.id)));
  const shown = $derived(filter.trim() ? sessions.filter((s) => s.title.toLowerCase().includes(filter.trim().toLowerCase())) : sessions);

  async function newSession() {
    askForNotifications();
    starting = true;
    error = null;
    try {
      const l = await api.newSession(project.path);
      go.session(l.id);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "cap") capPrompt.current = { message: err.message, idle: (err.detail as { idle?: LiveInfo[] })?.idle ?? [], retry: newSession };
      else error = err.message;
    } finally {
      starting = false;
    }
  }

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (e.key === "Enter" && e.ctrlKey && el.tagName !== "TEXTAREA") {
      e.preventDefault();
      newSession();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="head">
  <div>
    <h1>{base(project.path)}</h1>
    <div class="mono faint">{project.path}</div>
  </div>
  <div class="tools">
    <input placeholder="Filter sessions" bind:value={filter} aria-label="Filter sessions" />
    <button class="new mono" onclick={newSession} disabled={starting} title="Ctrl+Enter">{starting ? "Starting…" : "New session"}</button>
  </div>
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}

<div class="table" role="table" aria-label="Sessions">
  <div class="row th" role="row">
    <span role="columnheader">Session</span>
    <span role="columnheader">Last active</span>
    <span role="columnheader" class="num">Prompts</span>
    <span role="columnheader" class="num">Output</span>
    <span role="columnheader">Model</span>
  </div>
  {#each fresh as l (l.id)}
    <button class="row" role="row" onclick={() => go.session(l.id)}>
      <span class="title" role="cell"><span class="live" data-state={l.state}>●</span> New session <span class="branch mono">{STATE_LABEL[l.state]}</span></span>
      <span class="mono muted" role="cell">now</span>
      <span class="mono muted num" role="cell">0</span>
      <span class="mono muted num" role="cell">0</span>
      <span class="mono faint" role="cell"></span>
    </button>
  {/each}
  {#each shown as s (s.id)}
    {@const l = live.byId[s.id]}
    <button class="row" role="row" onclick={() => go.session(s.id)}>
      <span class="title" role="cell">
        {#if l}<span class="live" data-state={l.state} title={STATE_LABEL[l.state]}>●</span>{/if}
        {s.title}
        {#if s.git_branch && s.git_branch !== "HEAD"}<span class="branch mono">{s.git_branch}</span>{/if}
      </span>
      <span class="mono muted" role="cell" title={s.last_at ?? ""}>{ago(s.last_at)}</span>
      <span class="mono muted num" role="cell">{s.prompts}</span>
      <span class="mono muted num" role="cell">{tokens(s.output_tokens)}</span>
      <span class="mono faint" role="cell">{model(s.model)}</span>
    </button>
  {:else}
    {#if !fresh.length}<p class="none muted">{filter ? "No sessions match." : "No sessions yet in this project. Start one with Ctrl+Enter."}</p>{/if}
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
  .tools {
    display: flex;
    gap: 8px;
  }
  input {
    width: 220px;
  }
  .new {
    font-size: 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 4px 12px;
    white-space: nowrap;
  }
  .new:hover:not(:disabled) {
    background: var(--surface);
  }
  .error {
    color: var(--danger);
    padding: 8px 24px;
    margin: 0;
    border-bottom: 1px solid var(--border);
  }
  .live {
    font-size: 9px;
    color: var(--muted);
    margin-right: 6px;
    vertical-align: 1px;
  }
  .live[data-state="running"],
  .live[data-state="starting"],
  .live[data-state="needs-you"] {
    color: var(--accent);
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
