<script lang="ts">
  import { api, ApiError, type Group, type LiveInfo, type Project, type Session } from "../lib/api";
  import { ago, base, model, tokens } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import { capPrompt, live, STATE_LABEL } from "../lib/live.svelte";
  import { askForNotifications } from "../lib/notify";
  import Confirm from "./Confirm.svelte";

  type Scope = { kind: "project"; project: Project } | { kind: "group"; group: Group };
  let { scope, sessions, sections, onchanged }: { scope: Scope; sessions: Session[]; sections: string[]; onchanged: () => unknown } = $props();

  let filter = $state("");
  let starting = $state(false);
  let error = $state<string | null>(null);
  let editing = $state(false);
  let alias = $state("");
  let section = $state("");
  let confirmDelete = $state(false);

  const title = $derived(scope.kind === "project" ? base(scope.project.path) : scope.group.name);
  const currentAlias = $derived(scope.kind === "project" ? scope.project.alias : scope.group.alias);

  // Live sessions with no transcript yet (no prompt sent) aren't in the index.
  const fresh = $derived(
    Object.values(live.byId).filter((l) =>
      scope.kind === "project" ? l.key === scope.project.key && !l.group && !sessions.some((s) => s.id === l.id) : l.group === scope.group.id && !sessions.some((s) => s.id === l.id),
    ),
  );
  const shown = $derived(filter.trim() ? sessions.filter((s) => s.title.toLowerCase().includes(filter.trim().toLowerCase())) : sessions);

  async function newSession() {
    askForNotifications();
    starting = true;
    error = null;
    try {
      const l = await api.newSession(scope.kind === "project" ? { cwd: scope.project.path } : { group: scope.group.id });
      go.session(l.id);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "cap") capPrompt.current = { message: err.message, idle: (err.detail as { idle?: LiveInfo[] })?.idle ?? [], retry: newSession };
      else error = err.message;
    } finally {
      starting = false;
    }
  }

  function edit() {
    alias = currentAlias ?? "";
    section = (scope.kind === "project" ? scope.project.section : scope.group.section) ?? "";
    editing = true;
    error = null;
  }

  async function save() {
    error = null;
    try {
      if (scope.kind === "project") await api.setMeta(scope.project.key, { alias, section });
      else {
        const g = scope.group;
        await api.saveGroup({ id: g.id, name: g.name, alias, primary: g.primary, dirs: g.dirs, section });
      }
      editing = false;
      onchanged();
    } catch (e) {
      error = (e as Error).message;
    }
  }

  async function toggleHidden() {
    if (scope.kind !== "project") return;
    await api.setMeta(scope.project.key, { hidden: !scope.project.hidden });
    onchanged();
  }

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (e.key === "Enter" && e.ctrlKey && el.tagName !== "TEXTAREA" && el.tagName !== "INPUT") {
      e.preventDefault();
      newSession();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="head">
  <div class="name">
    <h1>{title} {#if currentAlias}<span class="alias mono">@{currentAlias}</span>{/if}</h1>
    {#if scope.kind === "project"}
      <div class="mono faint">{scope.project.path}</div>
    {:else}
      <div class="mono faint">{scope.group.primary} <span class="muted">(starts here)</span></div>
      {#each scope.group.dirs as d}<div class="mono faint">+ {d}</div>{/each}
    {/if}
  </div>
  <div class="tools">
    <input placeholder="Filter sessions" bind:value={filter} aria-label="Filter sessions" />
    <button class="btn mono" onclick={edit}>Edit</button>
    <button class="btn new mono" onclick={newSession} disabled={starting} title="Ctrl+Enter">{starting ? "Starting…" : "New session"}</button>
  </div>
</div>

{#if editing}
  <form class="edit" onsubmit={(e) => (e.preventDefault(), save())}>
    <label>Alias <span class="mono faint">@</span><input class="mono" bind:value={alias} placeholder="shop" maxlength="32" /></label>
    <label>Section <input bind:value={section} placeholder="Client work" list="sections" maxlength="40" /></label>
    <datalist id="sections">{#each sections as s}<option value={s}></option>{/each}</datalist>
    <button class="btn mono" type="submit">Save</button>
    <button class="btn mono" type="button" onclick={() => (editing = false)}>Cancel</button>
    {#if scope.kind === "project"}
      <label class="ask"
        ><input
          type="checkbox"
          checked={!scope.project.askOff}
          onchange={async (e) => {
            if (scope.kind !== "project") return;
            await api.setAskOff(scope.project.key, !(e.currentTarget as HTMLInputElement).checked);
            onchanged();
          }}
        /> Ask, don't guess</label
      >
      <button class="btn mono right" type="button" onclick={toggleHidden}>{scope.project.hidden ? "Show in sidebar" : "Hide from sidebar"}</button>
    {:else}
      <button class="btn mono right danger" type="button" onclick={() => (confirmDelete = true)}>Delete group</button>
    {/if}
  </form>
  <p class="hint faint">Start a workspace message with <span class="mono">@{alias || "alias"}</span> to send it here.</p>
{/if}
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
    {#if !fresh.length}<p class="none muted">{filter ? "No sessions match." : "No sessions yet. Start one with Ctrl+Enter."}</p>{/if}
  {/each}
</div>

{#if confirmDelete && scope.kind === "group"}
  <Confirm
    title="Delete this group?"
    body="Its sessions stay, and show under {base(scope.group.primary)} again. The folders aren't touched."
    confirm="Delete group"
    danger
    oncancel={() => (confirmDelete = false)}
    onconfirm={async () => {
      confirmDelete = false;
      await api.deleteGroup(scope.kind === "group" ? scope.group.id : "");
      await onchanged();
      go.workspace();
    }}
  />
{/if}

<style>
  .head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    padding: 24px 28px 18px;
    border-bottom: 1px solid var(--border);
  }
  .name {
    min-width: 0;
  }
  h1 {
    font-size: 17px;
    font-weight: 600;
    margin: 0 0 6px;
  }
  .alias {
    font-size: 12px;
    font-weight: 400;
    color: var(--accent);
    margin-left: 6px;
  }
  .tools {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }
  .tools input {
    width: 200px;
  }
  .btn {
    font-size: 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 4px 12px;
    white-space: nowrap;
    color: var(--muted);
  }
  .btn:hover:not(:disabled) {
    background: var(--surface);
    color: var(--text);
  }
  .new {
    color: var(--text);
  }
  .danger {
    color: var(--danger);
  }
  .edit {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
    padding: 12px 24px 4px;
  }
  .edit label {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font-size: 12px;
  }
  .edit input {
    width: 160px;
  }
  .right {
    margin-left: auto;
  }
  .hint {
    padding: 0 24px 10px;
    margin: 0;
    font-size: 11.5px;
    border-bottom: 1px solid var(--border);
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
    padding: 11px 28px;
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
