<script lang="ts">
  import { settings } from "../lib/settings.svelte";
  import { CHECKS } from "../lib/checks";

  let error = $state<string | null>(null);
  let saved = $state(false);
  let askText = $state("");
  let windows = $state("");
  let loadedFor: unknown = null;

  // Fill the editable copies once settings arrive.
  $effect(() => {
    const s = settings.current;
    if (!s || loadedFor === s) return;
    if (loadedFor === null) {
      askText = s.askText || s.defaultAskText;
      windows = Object.entries(s.contextWindows).map(([k, v]) => `${k} ${v}`).join("\n");
    }
    loadedFor = s;
  });

  async function save(patch: Parameters<typeof settings.save>[0]) {
    error = null;
    try {
      await settings.save(patch);
      saved = true;
      setTimeout(() => (saved = false), 1500);
    } catch (e) {
      error = (e as Error).message;
    }
  }

  function saveWindows() {
    const table: Record<string, number> = {};
    for (const line of windows.split("\n")) {
      const m = line.trim().match(/^(\S+)\s+([\d_,]+)$/);
      if (!line.trim()) continue;
      if (!m) return (error = `Can't read "${line.trim()}". Use one "model-name tokens" per line.`);
      table[m[1]!] = Number(m[2]!.replace(/[_,]/g, ""));
    }
    if (!table.default) table.default = 200_000;
    save({ contextWindows: table });
  }

  const num = (e: Event) => Number((e.currentTarget as HTMLInputElement).value);
</script>

<div class="bar">
  <span class="title">Settings</span>
  {#if saved}<span class="mono faint">Saved</span>{/if}
  {#if error}<span class="error">{error}</span>{/if}
</div>

{#if settings.current}
  {@const s = settings.current}
  <div class="scroll">
    <section>
      <h2>Live sessions</h2>
      <label class="line">Stop a session that's waited for you this many minutes <input type="number" min="0" max="1440" value={s.idleMinutes} onchange={(e) => save({ idleMinutes: num(e) })} /> <span class="faint">0 = never</span></label>
      <label class="line">Most sessions live at once <input type="number" min="1" max="20" value={s.maxLive} onchange={(e) => save({ maxLive: num(e) })} /></label>
      <label class="line">Workspace messages resume a project's latest session if it was active in the last <input type="number" min="0" max="720" value={s.resumeWithinHours} onchange={(e) => save({ resumeWithinHours: num(e) })} /> hours</label>
    </section>

    <section>
      <h2>Ask, don't guess</h2>
      <label class="line"><input type="checkbox" checked={s.askDontGuess} onchange={(e) => save({ askDontGuess: (e.currentTarget as HTMLInputElement).checked })} /> Add this to every session Switchboard starts</label>
      <textarea bind:value={askText} rows="3" aria-label="Instruction text"></textarea>
      <div class="actions">
        <button class="mono" onclick={() => save({ askText: askText.trim() === s.defaultAskText ? "" : askText.trim() })}>Save text</button>
        <button class="mono" onclick={() => ((askText = s.defaultAskText), save({ askText: "" }))}>Reset</button>
      </div>
      <p class="faint small">Sent with <span class="mono">--append-system-prompt</span> when a session starts or resumes. Turn it off for one project from that project's Edit panel. Sessions started in VS Code aren't affected.</p>
    </section>

    <section>
      <h2>Hints before sending</h2>
      {#each CHECKS as c (c.id)}
        <label class="line"
          ><input
            type="checkbox"
            checked={!s.mutedChecks.includes(c.id)}
            onchange={(e) => save({ mutedChecks: (e.currentTarget as HTMLInputElement).checked ? s.mutedChecks.filter((x) => x !== c.id) : [...s.mutedChecks, c.id] })}
          />
          {c.label}</label
        >
      {/each}
    </section>

    <section>
      <h2>Tips</h2>
      <label class="line"><input type="checkbox" checked={s.tips} onchange={(e) => save({ tips: (e.currentTarget as HTMLInputElement).checked })} /> Show a tip in the session panel when one fits</label>
      {#if s.dismissedTips.length}
        <p class="faint small">{s.dismissedTips.length} dismissed. <button class="link" onclick={() => save({ dismissedTips: [] })}>Show them again</button></p>
      {/if}
    </section>

    <section>
      <h2>Context windows</h2>
      <p class="faint small">The context meter compares each session against these. One per line: a word from the model name, then its window in tokens. The first match wins; "default" is used otherwise. Windows change between models and plans, so adjust these if the meter looks wrong.</p>
      <textarea class="mono" bind:value={windows} rows="5" aria-label="Context windows"></textarea>
      <div class="actions"><button class="mono" onclick={saveWindows}>Save</button></div>
    </section>
  </div>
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
  .error {
    color: var(--danger);
    font-size: 12px;
  }
  .scroll {
    overflow-y: auto;
    flex: 1;
  }
  section {
    padding: 18px 24px;
    border-bottom: 1px solid var(--border);
    max-width: 760px;
  }
  h2 {
    font-size: 13px;
    font-weight: 600;
    margin: 0 0 12px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    color: var(--muted);
  }
  input[type="number"] {
    width: 72px;
  }
  textarea {
    display: block;
    width: 100%;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    color: var(--text);
    font: 13px/1.5 var(--sans);
    padding: 8px 10px;
    resize: vertical;
  }
  textarea.mono {
    font: 12px/1.5 var(--mono);
  }
  .actions {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }
  .actions button {
    font-size: 11.5px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 3px 10px;
  }
  .small {
    font-size: 11.5px;
    margin: 8px 0;
    line-height: 1.5;
  }
  .link {
    text-decoration: underline;
    color: var(--muted);
  }
</style>
