<script lang="ts">
  import { api, ApiError, type Session, type Tip } from "../lib/api";
  import { day, model, tokens } from "../lib/format";
  import { live } from "../lib/live.svelte";
  import { settings } from "../lib/settings.svelte";
  import { composer } from "../lib/composer.svelte";
  import { tipMatches, tipVars, windowFor } from "../lib/checks";
  import { go } from "../lib/route.svelte";

  let { session, files, group, prompts }: { session: Session; files: string[]; group: string | null; prompts: string[] } = $props();

  const rel = (f: string) => {
    const root = session.project.toLowerCase();
    return f.toLowerCase().startsWith(root) ? f.slice(root.length).replace(/^[\\/]/, "") : f;
  };
  const ENTRY: Record<string, string> = { "claude-vscode": "VS Code", "claude-desktop": "Desktop app", cli: "Terminal" };

  // ---------- context meter ----------
  const windowSize = $derived(windowFor(session.model, settings.current?.contextWindows ?? { default: 200_000 }));
  const pct = $derived(windowSize ? Math.min(100, (session.context_tokens / windowSize) * 100) : 0);
  const level = $derived(pct >= 90 ? "high" : pct >= 75 ? "warn" : pct >= 50 ? "mid" : "ok");

  let focus = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let done = $state<string | null>(null);

  async function compact() {
    busy = true;
    error = null;
    try {
      await api.command(session.id, `/compact${focus.trim() ? " " + focus.trim() : ""}`);
      done = "Compacting. Claude summarises the conversation and carries on from the summary.";
      focus = "";
    } catch (e) {
      error = (e as ApiError).message;
    } finally {
      busy = false;
    }
  }

  async function freshSession() {
    busy = true;
    error = null;
    try {
      const l = await api.newSession(group ? { group } : { cwd: session.project });
      go.session(l.id);
    } catch (e) {
      error = (e as ApiError).message;
    } finally {
      busy = false;
    }
  }

  // ---------- tips ----------
  let tips = $state<Tip[]>([]);
  $effect(() => {
    void settings.current?.tips;
    api.tips().then((t) => (tips = t)).catch(() => {});
  });
  const tip = $derived.by(() => {
    if (!settings.current?.tips) return null;
    const draftHere = composer.key === "session:" + session.id;
    const v = tipVars({ contextPct: pct, prompts, edits: files.length, draft: draftHere ? composer.text : "", attachments: draftHere ? composer.attachments : [] });
    return tips.find((t) => tipMatches(t, v)) ?? null;
  });
  async function dismiss(id: string) {
    await settings.save({ dismissedTips: [...(settings.current?.dismissedTips ?? []), id] });
    tips = tips.filter((t) => t.id !== id);
  }
  // Tip text is ours (repo files), with `code` spans only.
  const tipHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!).replace(/`([^`]+)`/g, "<code>$1</code>");
</script>

<aside>
  <section>
    <div class="label">Context</div>
    <div class="row">
      <span class="big mono">{tokens(session.context_tokens)}</span>
      <span class="faint mono small">/ {tokens(windowSize)} · {Math.round(pct)}%</span>
    </div>
    <div class="meter" data-level={level} role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(pct)} aria-label="Context used">
      <span style="width: {pct}%"></span>
    </div>
    {#if level === "high"}
      <p class="note warn">Nearly full. Compact now, or start a fresh session for the next task.</p>
    {:else if level === "warn"}
      <p class="note">Getting full. Compact with a focus to keep what matters.</p>
    {:else if level === "mid"}
      <p class="note faint">Half used. Fine for now.</p>
    {/if}
    {#if level === "warn" || level === "high"}
      <input class="focus" bind:value={focus} placeholder="Focus, e.g. keep the API decisions" aria-label="Compact focus" />
      <div class="actions">
        <button class="mono" onclick={compact} disabled={busy}>Compact</button>
        <button class="mono" onclick={freshSession} disabled={busy}>New session</button>
      </div>
      <p class="faint small">
        Compact sends <span class="mono">/compact{focus.trim() ? " " + focus.trim() : ""}</span>{live.byId[session.id] ? "" : " (resumes this session first)"}. New session starts a clean one in the same {group ? "group" : "folder"}; this one stays as it is.
      </p>
    {/if}
    {#if done}<p class="note">{done}</p>{/if}
    {#if error}<p class="note warn">{error}</p>{/if}
  </section>

  {#if tip}
    <section class="tip">
      <div class="label">Tip</div>
      <p>{@html tipHtml(tip.text)}</p>
      <button class="mono dismiss" onclick={() => dismiss(tip.id)}>Don't show again</button>
    </section>
  {/if}

  <section>
    <div class="label">Session</div>
    <dl class="mono">
      <dt>Model</dt>
      <dd>{model(session.model) || "–"}</dd>
      <dt>Branch</dt>
      <dd>{session.git_branch || "–"}</dd>
      <dt>Prompts</dt>
      <dd>{session.prompts}</dd>
      <dt>Replies</dt>
      <dd>{session.replies}</dd>
      <dt>Output</dt>
      <dd>{tokens(session.output_tokens)}</dd>
      <dt>From</dt>
      <dd>{ENTRY[session.entrypoint ?? ""] ?? session.entrypoint ?? "–"}</dd>
      <dt>Started</dt>
      <dd>{day(session.started_at ?? "")}</dd>
    </dl>
  </section>

  <section class="files">
    <div class="label">Files changed <span class="faint">{files.length || ""}</span></div>
    {#if files.length}
      <ul class="mono">
        {#each files.slice(0, 200) as f}
          <li title={f}>{rel(f)}</li>
        {/each}
      </ul>
    {:else}
      <p class="faint small">None</p>
    {/if}
  </section>
</aside>

<style>
  aside {
    border-left: 1px solid var(--border);
    background: var(--surface);
    overflow-y: auto;
    min-height: 0;
  }
  section {
    padding: 18px;
    border-bottom: 1px solid var(--border);
  }
  .label {
    margin-bottom: 8px;
  }
  .row {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .big {
    font-size: 18px;
  }
  .small {
    font-size: 11px;
    margin: 6px 0 0;
    line-height: 1.45;
  }
  .meter {
    height: 4px;
    background: var(--raised);
    border-radius: 2px;
    margin-top: 8px;
    overflow: hidden;
  }
  .meter span {
    display: block;
    height: 100%;
    background: var(--muted);
  }
  .meter[data-level="warn"] span,
  .meter[data-level="high"] span {
    background: var(--accent);
  }
  .note {
    font-size: 12px;
    margin: 8px 0 0;
    color: var(--muted);
    line-height: 1.45;
  }
  .note.warn {
    color: var(--accent);
  }
  .focus {
    width: 100%;
    margin-top: 8px;
    font-size: 12px;
  }
  .actions {
    display: flex;
    gap: 6px;
    margin-top: 6px;
  }
  .actions button {
    font-size: 11px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 3px 9px;
  }
  .tip p {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--text);
  }
  .tip :global(code) {
    font: 11.5px var(--mono);
    background: var(--raised);
    border-radius: 3px;
    padding: 0 3px;
  }
  .dismiss {
    font-size: 10.5px;
    color: var(--faint);
    margin-top: 8px;
  }
  dl {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    gap: 4px 8px;
    margin: 0;
    font-size: 11.5px;
  }
  dt {
    color: var(--faint);
  }
  dd {
    margin: 0;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    font-size: 11.5px;
    color: var(--muted);
    display: grid;
    gap: 3px;
  }
  li {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
  }
  .files {
    border-bottom: 0;
  }
</style>
