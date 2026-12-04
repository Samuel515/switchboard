<script lang="ts">
  // One timeline across live and recent sessions, and one composer that routes by target or "@alias ".
  // Each project keeps its own Claude session: switching never moves context between them.
  import { onMount, tick } from "svelte";
  import { api, ApiError, socket, type Group, type LiveInfo, type Project, type Target, type TimelineItem } from "../lib/api";
  import { base } from "../lib/format";
  import { go } from "../lib/route.svelte";
  import { capPrompt, live } from "../lib/live.svelte";
  import { askForNotifications } from "../lib/notify";
  import TurnView from "./TurnView.svelte";
  import Confirm from "./Confirm.svelte";

  let { projects, groups, target = $bindable() }: { projects: Project[]; groups: Group[]; target: Target | null } = $props();

  let items = $state<TimelineItem[]>([]);
  let loaded = $state(false);
  let scroller: HTMLDivElement;
  let atBottom = true;
  let text = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let note = $state<string | null>(null);
  let plan = $state<{ kind: string; title?: string } | null>(null);
  let confirm = $state<{ body: string; run: () => void } | null>(null);
  let box: HTMLTextAreaElement;

  const choices = $derived([
    ...groups.map((g) => ({ value: `g:${g.id}`, label: `${g.name}${g.alias ? `  @${g.alias}` : ""}`, target: { kind: "group", id: g.id } as Target })),
    ...projects.filter((p) => !p.hidden).map((p) => ({ value: `p:${p.key}`, label: `${base(p.path)}${p.alias ? `  @${p.alias}` : ""}`, target: { kind: "project", key: p.key } as Target })),
  ]);
  const value = $derived(target ? (target.kind === "group" ? `g:${target.id}` : `p:${target.key}`) : "");

  // "@alias rest" picks the target as you type.
  const aliased = $derived.by(() => {
    const m = text.match(/^@([a-z0-9][a-z0-9._-]{0,31})(\s|$)/i);
    if (!m) return null;
    const a = m[1]!.toLowerCase();
    const g = groups.find((x) => x.alias === a);
    if (g) return { kind: "group", id: g.id } as Target;
    const p = projects.find((x) => x.alias === a);
    if (p) return { kind: "project", key: p.key } as Target;
    return undefined; // looks like an alias, but none matches
  });
  const effective = $derived(aliased ?? target);
  const effectiveLabel = $derived(effective ? choices.find((c) => c.value === (effective.kind === "group" ? `g:${effective.id}` : `p:${effective.key}`))?.label : null);

  async function load() {
    const keep = atBottom;
    items = await api.timeline();
    loaded = true;
    await tick();
    if (keep && scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const reload = () => {
    clearTimeout(timer);
    timer = setTimeout(load, 500);
  };

  onMount(() => {
    load();
    const off = socket.on((m) => (m.type === "sessions-changed" || m.type === "turn-done") && reload());
    return () => {
      off();
      clearTimeout(timer);
    };
  });

  // Preview where the message will go.
  $effect(() => {
    const t = effective;
    plan = null;
    if (!t) return;
    void Object.keys(live.byId).length;
    api.plan(t).then((p) => (plan = p)).catch(() => (plan = null));
  });

  async function send(force = false) {
    const t = text.trim();
    if (!t || busy) return;
    if (aliased === undefined) return (error = "No project or group has that alias.");
    if (!effective) return (error = "Pick where to send it, or start with @alias.");
    askForNotifications();
    busy = true;
    error = null;
    try {
      const r = await api.route(t, aliased ? undefined : (target ?? undefined), force);
      if (aliased) target = r.target;
      text = "";
      note = r.action === "new" ? "Started a new session." : r.action === "resume" ? "Resumed the latest session." : null;
      setTimeout(() => (note = null), 4000);
      atBottom = true;
      reload();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "elsewhere") confirm = { body: err.message + " Close it there first, or continue anyway.", run: () => send(true) };
      else if (err.code === "cap") capPrompt.current = { message: err.message, idle: (err.detail as { idle?: LiveInfo[] })?.idle ?? [], retry: () => send(force) };
      else error = err.message;
    } finally {
      busy = false;
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  }

  $effect(() => {
    void text;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = Math.min(box.scrollHeight, window.innerHeight * 0.4) + "px";
  });

  const dayOf = (i: TimelineItem) => i.turn.ts.slice(0, 10);
  const planText = $derived(
    !plan ? "" : plan.kind === "live" ? `goes to the live session "${plan.title}"` : plan.kind === "resume" ? `resumes "${plan.title}"` : "starts a new session",
  );
</script>

<div class="bar">
  <span class="title">Workspace</span>
  <span class="mono faint">Recent turns from live sessions and the last 24 hours</span>
</div>

<div class="scroll" bind:this={scroller} onscroll={() => (atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40)}>
  {#if loaded && !items.length}
    <p class="empty muted">Nothing in the last day. Pick a project below, or start with <span class="mono">@alias</span>, and send a message.</p>
  {/if}
  {#each items as it, i (it.sessionId + it.turn.uuid)}
    {#if i === 0 || dayOf(it) !== dayOf(items[i - 1]!)}
      <div class="day mono">{new Date(it.turn.ts).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</div>
    {/if}
    {#if i === 0 || it.sessionId !== items[i - 1]!.sessionId}
      <button class="session mono" onclick={() => go.session(it.sessionId)}>{it.tag} · {it.title}</button>
    {/if}
    <TurnView turn={it.turn} sessionId={it.sessionId} highlighted={false} tag={it.tag} ontag={() => go.session(it.sessionId)} />
  {/each}
</div>

<div class="composer">
  <textarea bind:this={box} bind:value={text} onkeydown={onKey} rows="2" placeholder="Message a project. Start with @alias to pick one." aria-label="Workspace message"></textarea>
  <div class="row">
    <label class="mono faint"
      >To
      <select
        value={value}
        onchange={(e) => (target = choices.find((c) => c.value === (e.currentTarget as HTMLSelectElement).value)?.target ?? null)}
        aria-label="Send to"
        disabled={!!aliased}
      >
        <option value="" disabled>Choose a project</option>
        {#each choices as c (c.value)}<option value={c.value}>{c.label}</option>{/each}
      </select>
    </label>
    <span class="hint mono faint">
      {#if aliased === undefined}No project or group has that alias.
      {:else if effective}{aliased ? `@ → ${effectiveLabel}: ` : ""}{planText}{/if}
      {#if note}<span class="note">{note}</span>{/if}
    </span>
    <button class="send" onclick={() => send()} disabled={!text.trim() || busy}>{busy ? "Sending…" : "Send"} <kbd>Ctrl ↵</kbd></button>
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

{#if confirm}
  <Confirm
    title="This session may be open elsewhere"
    body={confirm.body}
    confirm="Continue anyway"
    danger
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
    gap: 12px;
    height: 41px;
    padding: 0 20px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .bar .mono {
    font-size: 11px;
  }
  .scroll {
    overflow-y: auto;
    flex: 1;
    padding: 8px 0 32px;
  }
  .empty {
    padding: 40px 24px;
    text-align: center;
  }
  .day {
    font-size: 11px;
    color: var(--faint);
    padding: 16px 20px 4px;
  }
  .session {
    display: block;
    margin: 12px 0 0 100px;
    font-size: 11px;
    color: var(--faint);
    border-top: 1px solid var(--border);
    padding-top: 8px;
    width: calc(100% - 124px);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .session:hover {
    color: var(--muted);
  }
  .composer {
    border-top: 1px solid var(--border);
    padding: 10px 20px 12px;
    flex-shrink: 0;
  }
  textarea {
    display: block;
    width: 100%;
    resize: none;
    font: 14px/1.5 var(--sans);
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-panel);
    padding: 9px 12px;
    outline: none;
  }
  textarea:focus {
    border-color: var(--border-strong);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 8px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
  }
  select {
    max-width: 260px;
    font-size: 12px;
    padding: 3px 6px;
  }
  .hint {
    font-size: 11px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    color: var(--muted);
    margin-left: 8px;
  }
  .send {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 4px 10px;
    flex-shrink: 0;
  }
  .send:disabled {
    color: var(--faint);
    border-color: var(--border);
    cursor: default;
  }
  kbd {
    font: 10.5px var(--mono);
    color: var(--faint);
  }
  .error {
    color: var(--danger);
    margin: 8px 0 0;
    font-size: 12px;
  }
</style>
