<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { api, ApiError, type LiveInfo, type Page, type Session, type Turn, type Hit } from "../lib/api";
  import { base, day } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import { capPrompt, live as liveStore, STATE_LABEL } from "../lib/live.svelte";
  import TurnView from "./TurnView.svelte";
  import PromptBox from "./PromptBox.svelte";
  import Terminal from "./Terminal.svelte";
  import Confirm from "./Confirm.svelte";
  import PermissionCard from "./PermissionCard.svelte";
  import { askForNotifications } from "../lib/notify";

  let { id, uuid, version, changed, onload }: { id: string; uuid?: string; version: number; changed: string[]; onload: (s: Session, files: string[], group: string | null, prompts: string[]) => void } = $props();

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

  // ---------- live ----------
  const live = $derived(liveStore.byId[id] ?? null);
  let terminal = $state(false);
  let busy = $state(false);
  let notice = $state<string | null>(null);
  let confirm = $state<{ title: string; body: string; confirm: string; danger?: boolean; run: () => void } | null>(null);

  // Claude Code is asking something only the terminal can answer: open it.
  let lastState: string | undefined;
  $effect(() => {
    const st = live?.state;
    // A permission request gets its own card instead.
    if (st === "needs-you" && lastState !== "needs-you" && !live?.permission) terminal = true;
    lastState = st;
  });

  /** Runs a live action; "open elsewhere" asks first, then retries with force. */
  async function act(f: (force: boolean) => Promise<unknown>, force = false): Promise<boolean> {
    busy = true;
    notice = null;
    try {
      await f(force);
      return true;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "elsewhere") {
        confirm = {
          title: "This session may be open elsewhere",
          body: err.message + " Close it there first, or continue anyway.",
          confirm: "Continue anyway",
          danger: true,
          run: () => act(f, true),
        };
      } else if (err.code === "cap") {
        capPrompt.current = { message: err.message, idle: (err.detail as { idle?: LiveInfo[] })?.idle ?? [], retry: () => act(f, force) };
      } else notice = err.message;
      return false;
    } finally {
      busy = false;
    }
  }

  const sendText = (text: string) => {
    askForNotifications();
    return act((force) => api.send(id, text, force));
  };

  const composerHint = $derived(
    !live
      ? "Sending resumes this session"
      : live.state === "running"
        ? "Claude is working. Your message is sent when it's ready."
        : live.permission
          ? "Answer the permission request first. Your message waits until then."
          : live.state === "needs-you"
            ? "Answer Claude in the terminal first. Your message waits until then."
            : live.state === "starting"
              ? "Starting. Your message is sent when Claude is ready."
              : live.queued
                ? `${live.queued} queued`
                : "",
  );
  const resume = () => act((force) => api.resume(id, force));

  async function stop() {
    if (live?.state === "running") {
      confirm = { title: "Stop while Claude is working?", body: "Claude is in the middle of a turn. Stopping now interrupts it. You can resume the session later.", confirm: "Stop now", danger: true, run: () => act(() => api.stop(id, true)) };
      return;
    }
    await act(() => api.stop(id));
  }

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
      onload(p.session, p.files, p.group, promptsOf(turns));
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
      // The last turn grows in place (tool results, replies), so always merge.
      const keep = atBottom;
      const known = new Set(turns.map((t) => t.uuid));
      const fresh = new Map(p.turns.map((t) => [t.uuid, t]));
      // Replace turns that grew (a reply still being written), then append new ones.
      turns = [...turns.map((t) => fresh.get(t.uuid) ?? t), ...p.turns.filter((t) => !known.has(t.uuid))];
      total = p.total;
      session = p.session;
      onload(p.session, p.files, p.group, promptsOf(turns));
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

  // The palette's "Toggle terminal".
  $effect(() => {
    const t = () => live && (terminal = !terminal);
    addEventListener("sb-terminal", t);
    return () => removeEventListener("sb-terminal", t);
  });

  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey && e.key === "`") {
      e.preventDefault();
      if (live) terminal = !terminal;
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      findOpen = true;
      tick().then(() => findInput?.select());
    } else if (e.key === "Escape" && findOpen) {
      findOpen = false;
      hits = [];
    }
  }

  /** The user's recent prompts, for tips. */
  const promptsOf = (ts: Turn[]) => ts.filter((t): t is Extract<Turn, { kind: "user" }> => t.kind === "user" && !t.command).map((t) => t.text).slice(-5);

  // Day dividers between turns on different days.
  const dayOf = (t: Turn) => (t.ts ? t.ts.slice(0, 10) : "");
</script>

<svelte:window onkeydown={onKey} />

<div class="bar">
  {#if session}
    <button class="crumb" onclick={() => go.project(session!.project_key)}>{base(session.project)}</button>
    <span class="faint">·</span>
    <span class="title">{session.title}</span>
    <span class="state mono" data-state={live?.state ?? "off"}>
      <span class="dot" aria-hidden="true"></span>{live ? (live.permission ? "waiting for your permission" : STATE_LABEL[live.state]) : "not live"}{live?.mode ? ` · ${live.mode} mode` : ""}
    </span>
    {#if live}
      <button class="action mono" onclick={() => (terminal = !terminal)} aria-pressed={terminal} title="Ctrl+`">Terminal</button>
      <button class="action mono" onclick={stop} disabled={busy}>Stop</button>
    {:else}
      <button class="action mono" onclick={resume} disabled={busy}>Resume</button>
    {/if}
  {/if}
</div>

{#if live?.error}
  <div class="banner error" role="alert">The last turn ended on an error: {live.error}</div>
{/if}
{#if live?.state === "needs-you" && !live.permission}
  <div class="banner">
    <span class="dot" aria-hidden="true"></span>
    Claude Code is asking something in the terminal{live.question ? `: ${live.question}` : "."}
  </div>
{/if}
{#if notice}
  <div class="banner error" role="alert">{notice} <button class="mono" onclick={() => (notice = null)}>Dismiss</button></div>
{/if}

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
      <TurnView turn={t} sessionId={id} highlighted={highlight === t.uuid} root={session?.project} />
    {/each}
    {#if session && !turns.length}
      <p class="msg muted">{live ? "Send a message to start." : "This session has no messages yet."}</p>
    {/if}
  {/if}
</div>

{#if live?.permission}
  {#key live.permission.reqId}
    <PermissionCard {id} p={live.permission} onterminal={() => (terminal = true)} />
  {/key}
{/if}
{#if terminal && live}
  <Terminal {id} onclose={() => (terminal = false)} />
{/if}
{#if session}
  <PromptBox draftKey={"session:" + id} project={session.project_key} placeholder="Message Claude" {busy} hint={composerHint} onsend={sendText} />
{/if}

{#if confirm}
  <Confirm
    title={confirm.title}
    body={confirm.body}
    confirm={confirm.confirm}
    danger={confirm.danger}
    oncancel={() => (confirm = null)}
    onconfirm={() => {
      const run = confirm!.run;
      confirm = null;
      run();
    }}
  />
{/if}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 48px;
    padding: 0 24px;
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
    color: var(--faint);
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--faint);
    flex-shrink: 0;
  }
  .state[data-state="running"],
  .state[data-state="starting"] {
    color: var(--accent);
  }
  .state[data-state="running"] .dot,
  .state[data-state="starting"] .dot {
    background: var(--accent);
    animation: pulse 1.6s ease-in-out infinite;
  }
  .state[data-state="idle"] {
    color: var(--muted);
  }
  .state[data-state="idle"] .dot {
    background: var(--muted);
  }
  .state[data-state="needs-you"] {
    color: var(--accent);
  }
  .state[data-state="needs-you"] .dot {
    background: var(--accent);
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  .action {
    font-size: 11px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    padding: 3px 9px;
  }
  .action:hover:not(:disabled),
  .action[aria-pressed="true"] {
    color: var(--text);
    border-color: var(--border-strong);
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 20px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
    font-size: 12.5px;
  }
  .banner .dot {
    background: var(--accent);
  }
  .banner.error {
    color: var(--danger);
  }
  .banner button {
    margin-left: auto;
    font-size: 11px;
    color: var(--muted);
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
