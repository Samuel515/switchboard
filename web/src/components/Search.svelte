<script lang="ts">
  import { onMount } from "svelte";
  import { api, type Hit, type Project } from "../lib/api";
  import { ago, base, snippetHtml } from "../lib/format";
  import { go } from "../lib/route.svelte";

  let { projects, onclose }: { projects: Project[]; onclose: () => void } = $props();
  let q = $state("");
  let project = $state("");
  let edits = $state(false);
  let hits = $state<Hit[]>([]);
  let active = $state(0);
  let searched = $state(false);
  let input: HTMLInputElement;
  let timer: ReturnType<typeof setTimeout>;
  let list = $state<HTMLDivElement>();

  // Results grouped by project, in the order they ranked.
  const groups = $derived.by(() => {
    const m = new Map<string, Hit[]>();
    for (const h of hits) (m.get(h.project_key) ?? m.set(h.project_key, []).get(h.project_key)!).push(h);
    return [...m.entries()];
  });
  const flat = $derived(groups.flatMap(([, hs]) => hs));

  $effect(() => {
    const query = { q, project, edits };
    clearTimeout(timer);
    if (!query.q.trim()) {
      hits = [];
      searched = false;
      return;
    }
    timer = setTimeout(async () => {
      hits = await api.search({ q: query.q, project: query.project || undefined, edits: query.edits });
      active = 0;
      searched = true;
    }, 120);
  });

  function open(h: Hit) {
    go.session(h.session_id, h.uuid);
    onclose();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") onclose();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      active = Math.min(flat.length - 1, active + 1);
      list?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      active = Math.max(0, active - 1);
      list?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && flat[active]) open(flat[active]!);
  }

  onMount(() => input.focus());
</script>

<div class="backdrop" onclick={onclose} role="presentation"></div>
<div class="panel" role="dialog" aria-label="Search all sessions" tabindex="-1" onkeydown={onKey}>
  <div class="top">
    <input bind:this={input} bind:value={q} placeholder="Search every session" aria-label="Search" />
    <select bind:value={project} aria-label="Project">
      <option value="">All projects</option>
      {#each projects as p}<option value={p.key}>{base(p.path)}</option>{/each}
    </select>
    <label class="mono muted"><input type="checkbox" bind:checked={edits} /> has edits</label>
  </div>
  <div class="results" bind:this={list}>
    {#each groups as [key, hs]}
      <div class="group label">{base(hs[0]!.project)}</div>
      {#each hs as h}
        {@const i = flat.indexOf(h)}
        <button class="hit" class:active={i === active} data-i={i} onclick={() => open(h)} onmousemove={() => (active = i)}>
          <div class="row1">
            <span class="title">{h.title}</span>
            <span class="mono faint">{h.role === "user" ? "you" : "claude"} · {ago(h.ts)}</span>
          </div>
          <div class="snippet">{@html snippetHtml(h.snippet)}</div>
        </button>
      {/each}
    {:else}
      <p class="none muted">{searched ? "No matches." : "Searches what you and Claude wrote in every session. Tool output isn't included."}</p>
    {/each}
  </div>
  <div class="keys mono faint">↑↓ to move · Enter to open · Esc to close</div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
  }
  .panel {
    position: fixed;
    top: 10vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(760px, calc(100vw - 32px));
    max-height: 72vh;
    display: flex;
    flex-direction: column;
    background: var(--raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-panel);
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
  }
  .top {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 10px;
    border-bottom: 1px solid var(--border);
  }
  .top > input {
    flex: 1;
    font-size: 14px;
    padding: 7px 10px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11.5px;
    white-space: nowrap;
  }
  .results {
    overflow-y: auto;
    padding: 6px;
  }
  .group {
    padding: 10px 8px 6px;
  }
  .hit {
    display: block;
    width: 100%;
    text-align: left;
    padding: 7px 8px;
    border-radius: var(--r-control);
  }
  .hit.active {
    background: var(--surface);
  }
  .row1 {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 12.5px;
  }
  .row1 .mono {
    font-size: 11px;
    flex-shrink: 0;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .snippet {
    color: var(--muted);
    font-size: 12.5px;
    margin-top: 2px;
    overflow-wrap: anywhere;
  }
  .none {
    padding: 16px 8px;
    margin: 0;
  }
  .keys {
    font-size: 11px;
    padding: 6px 12px;
    border-top: 1px solid var(--border);
  }
</style>
