<script lang="ts">
  // Ctrl+K: jump to a project, group or session, or run a command. Plain substring matching.
  import { onMount } from "svelte";
  import { api, type Group, type Project, type Session } from "../lib/api";
  import { ago, base } from "../lib/format";

  export type Command = { id: string; label: string; hint?: string; run: () => void };
  let {
    projects,
    groups,
    commands,
    onproject,
    ongroup,
    onsession,
    onclose,
  }: {
    projects: Project[];
    groups: Group[];
    commands: Command[];
    onproject: (p: Project) => void;
    ongroup: (g: Group) => void;
    onsession: (s: Session) => void;
    onclose: () => void;
  } = $props();

  let q = $state("");
  let active = $state(0);
  let sessions = $state<Session[]>([]);
  let input: HTMLInputElement;
  let list = $state<HTMLDivElement>();

  onMount(() => {
    input.focus();
    api.sessions({}).then((s) => (sessions = s.slice(0, 60))).catch(() => {});
  });

  type Row = { kind: string; label: string; detail?: string; run: () => void };
  const rows = $derived.by(() => {
    const t = q.trim().toLowerCase().replace(/^@/, "");
    const has = (...xs: (string | undefined)[]) => !t || xs.some((x) => x?.toLowerCase().includes(t));
    const out: Row[] = [];
    for (const c of commands) if (has(c.label)) out.push({ kind: "Command", label: c.label, detail: c.hint, run: c.run });
    for (const g of groups) if (has(g.name, g.alias)) out.push({ kind: "Group", label: g.name, detail: g.alias ? `@${g.alias}` : `${g.dirs.length + 1} folders`, run: () => ongroup(g) });
    for (const p of projects) if (has(base(p.path), p.alias, p.path)) out.push({ kind: "Project", label: base(p.path), detail: p.alias ? `@${p.alias}` : p.path, run: () => onproject(p) });
    for (const s of sessions) if (t && has(s.title)) out.push({ kind: "Session", label: s.title, detail: `${base(s.project)} · ${ago(s.last_at)}`, run: () => onsession(s) });
    if (t) {
      // Typed a name: things whose name starts with it first, then projects and groups, then commands.
      const order = ["Project", "Group", "Command", "Session"];
      const starts = (r: Row) => (r.label.toLowerCase().startsWith(t) || r.detail?.toLowerCase().startsWith("@" + t) ? 0 : 1);
      out.sort((a, b) => starts(a) - starts(b) || order.indexOf(a.kind) - order.indexOf(b.kind));
    }
    return out.slice(0, 50);
  });

  $effect(() => {
    void q;
    active = 0;
  });

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") onclose();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = Math.max(0, Math.min(rows.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)));
      list?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && rows[active]) {
      e.preventDefault();
      const r = rows[active]!;
      onclose();
      r.run();
    }
  }
</script>

<div class="backdrop" role="presentation" onclick={onclose}></div>
<div class="panel" role="dialog" aria-label="Command palette" tabindex="-1" onkeydown={onKey}>
  <input bind:this={input} bind:value={q} placeholder="Go to a project, group or session, or run a command" aria-label="Command" />
  <div class="list" bind:this={list} role="listbox">
    {#each rows as r, i}
      <button class="row" class:active={i === active} data-i={i} role="option" aria-selected={i === active} onmousemove={() => (active = i)} onclick={() => (onclose(), r.run())}>
        <span class="kind mono">{r.kind}</span>
        <span class="label">{r.label}</span>
        {#if r.detail}<span class="detail mono">{r.detail}</span>{/if}
      </button>
    {:else}
      <p class="none muted">No matches.</p>
    {/each}
  </div>
  <div class="keys mono faint">↑↓ to move · Enter to choose · Esc to close</div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    z-index: 10;
  }
  .panel {
    position: fixed;
    top: 12vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(640px, calc(100vw - 32px));
    max-height: 64vh;
    display: flex;
    flex-direction: column;
    background: var(--raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-panel);
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
    z-index: 11;
  }
  input {
    margin: 10px;
    font-size: 14px;
    padding: 7px 10px;
  }
  .list {
    overflow-y: auto;
    padding: 0 6px 6px;
  }
  .row {
    display: grid;
    grid-template-columns: 70px minmax(0, 1fr) auto;
    gap: 10px;
    align-items: baseline;
    width: 100%;
    text-align: left;
    padding: 6px 8px;
    border-radius: var(--r-control);
  }
  .row.active {
    background: var(--surface);
  }
  .kind {
    font-size: 10.5px;
    color: var(--faint);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail {
    font-size: 11px;
    color: var(--faint);
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .none {
    padding: 12px 8px;
    margin: 0;
  }
  .keys {
    font-size: 11px;
    padding: 6px 12px;
    border-top: 1px solid var(--border);
  }
</style>
