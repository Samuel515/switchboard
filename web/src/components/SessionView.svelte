<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { api, type Page, type Session, type Turn, type Hit } from "../lib/api";
  import { base, day } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import TurnView from "./TurnView.svelte";

  let { id, uuid, version, changed, onload }: { id: string; uuid?: string; version: number; changed: string[]; onload: (s: Session, files: string[]) => void } = $props();

  let session = $state<Session | null>(null);
  let turns = $state<Turn[]>([]);
  let start = $state(0);
  let total = $state(0);
  let error = $state<string | null>(null);
  let loadingOlder = $state(false);
  let scroller: HTMLDivElement;
  let atBottom = true;

  // In-session find (Ctrl+F): server-side search, then jump to each hit.
  let findOpen = $state(false);
  let findQ = $state("");
  let hits = $state<Hit[]>([]);
  let hitIndex = $state(0);
  let findInput = $state<HTMLInputElement>();
  let highlight = $state<string | null>(null);
  let lastFindQ = $state("");

  function onFindKey(e: KeyboardEvent) {
    if (e.key !== "Enter") return;
    if (hits.length && findQ === lastFindQ) step(e.shiftKey ? -1 : 1);
    else {
      lastFindQ = findQ;
      runFind();
    }
  }

  async function load(o: { around?: string } = {}): Promise<Page | null> {
    try {
      const p: Page = await api.page(id, o);
      session = p.session;
      turns = p.turns;
      start = p.start;
      total = p.total;
      error = null;
      onload(p.session, p.files);
      return p;
    } catch (e) {
      error = (e as Error).message;
      return null;
    }
  }

  async function loadOlder() {
    if (loadingOlder || start === 0) return;
    loadingOlder = true;
    const prevHeight = scroller.scrollHeight;
    const p = await api.page(id, { before: start });
    turns = [...p.turns, ...turns];
    start = p.start;
    await tick();
    scroller.scrollTop += scroller.scrollHeight - prevHeight;
    loadingOlder = false;
  }

  // Search hits point at a transcript line; the server says which turn holds it.
  async function reveal(target: string) {
    let focus = target;
    if (!turns.some((t) => t.uuid === target)) focus = (await load({ around: target }))?.focus ?? target;
    await tick();
    const el = scroller.querySelector(`[data-uuid="${CSS.escape(focus)}"]`);
    if (el) {
      // Offscreen turns have estimated heights until rendered, so re-aim until the position settles.
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      for (let i = 0; i < 8; i++) {
        el.scrollIntoView({ block: "start" });
        await frame();
        if (Math.abs(el.getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4) break;
      }
      highlight = focus;
      setTimeout(() => highlight === focus && (highlight = null), 1600);
    }
  }

  onMount(async () => {
    if (uuid) return reveal(uuid);
    await load();
    await tick();
    // Same settling for the bottom.
    for (let i = 0; i < 8; i++) {
      scroller.scrollTop = scroller.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4) break;
    }
  });

  // The index changed: if this session grew, append and stay at the bottom when already there.
  let lastVersion = untrack(() => version);
  $effect(() => {
    if (version === lastVersion) return;
    lastVersion = version;
    if (!untrack(() => changed).includes(id)) return;
    api.page(id, { before: undefined }).then(async (p) => {
      if (p.total === total) return;
      const keep = atBottom;
      const known = new Set(turns.map((t) => t.uuid));
      const fresh = new Map(p.turns.map((t) => [t.uuid, t]));
      // Replace turns that grew (a reply still being written), then append new ones.
      turns = [...turns.map((t) => fresh.get(t.uuid) ?? t), ...p.turns.filter((t) => !known.has(t.uuid))];
      total = p.total;
      session = p.session;
      onload(p.session, p.files);
      await tick();
      if (keep) scroller.scrollTop = scroller.scrollHeight;
    });
  });

  function onScroll() {
    atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    if (scroller.scrollTop < 300) loadOlder();
  }

  async function runFind() {
    if (!findQ.trim()) return (hits = []);
    hits = await api.search({ q: findQ, session: id });
    hitIndex = hits.length - 1;
    if (hits.length) reveal(hits[hitIndex]!.uuid);
  }

  function step(d: number) {
    if (!hits.length) return;
    hitIndex = (hitIndex + d + hits.length) % hits.length;
    reveal(hits[hitIndex]!.uuid);
  }

  function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      findOpen = true;
      tick().then(() => findInput?.select());
    } else if (e.key === "Escape" && findOpen) {
      findOpen = false;
      hits = [];
    }
  }

  // Day dividers between turns on different days.
  const dayOf = (t: Turn) => (t.ts ? t.ts.slice(0, 10) : "");
</script>

<svelte:window onkeydown={onKey} />

<div class="bar">
  {#if session}
    <button class="crumb" onclick={() => go.project(session!.project_key)}>{base(session.project)}</button>
    <span class="faint">·</span>
    <span class="title">{session.title}</span>
    <span class="state mono faint">not live</span>
  {/if}
</div>

{#if findOpen}
  <div class="find">
    <input bind:this={findInput} bind:value={findQ} placeholder="Find in this session" onkeydown={onFindKey} aria-label="Find in this session" />
    <span class="mono faint">{hits.length ? `${hitIndex + 1} / ${hits.length}` : findQ && lastFindQ === findQ ? "0 / 0" : ""}</span>
    <button onclick={() => step(-1)} aria-label="Previous match">↑</button>
    <button onclick={() => step(1)} aria-label="Next match">↓</button>
    <button onclick={() => ((findOpen = false), (hits = []))} aria-label="Close find">Esc</button>
  </div>
{/if}

<div class="scroll" bind:this={scroller} onscroll={onScroll}>
  {#if error}
    <p class="msg">{error}</p>
  {:else}
    {#if start > 0}
      <p class="msg mono faint">{loadingOlder ? "Loading earlier turns…" : `${start} earlier turns`}</p>
    {/if}
    {#each turns as t, i (t.uuid + ":" + i)}
      {#if i === 0 || dayOf(t) !== dayOf(turns[i - 1]!)}
        <div class="day mono">{day(t.ts)}</div>
      {/if}
      <TurnView turn={t} sessionId={id} highlighted={highlight === t.uuid} />
    {/each}
    {#if session && !turns.length}
      <p class="msg muted">This session has no messages yet.</p>
    {/if}
  {/if}
</div>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 41px;
    padding: 0 20px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    min-width: 0;
  }
  .crumb {
    color: var(--muted);
  }
  .crumb:hover {
    color: var(--text);
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .state {
    font-size: 11px;
  }
  .find {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 20px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
  }
  .find input {
    width: 280px;
  }
  .find button {
    color: var(--muted);
    font: 11px var(--mono);
    padding: 2px 6px;
    border: 1px solid var(--border);
    border-radius: var(--r-control);
  }
  .scroll {
    overflow-y: auto;
    flex: 1;
    padding: 8px 0 48px;
  }
  .msg {
    text-align: center;
    padding: 10px;
    margin: 0;
  }
  .day {
    font-size: 11px;
    color: var(--faint);
    padding: 16px 20px 4px 20px;
  }
</style>
