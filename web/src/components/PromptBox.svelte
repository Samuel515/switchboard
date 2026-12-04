<script lang="ts">
  // The composer used by sessions and the workspace: autosaved draft, optional structure
  // headings, attachments (with PDF/DOCX → Markdown), and pre-send hints. All plain code.
  import { onMount } from "svelte";
  import { api } from "../lib/api";
  import { runChecks, type AttachmentInfo, type Check } from "../lib/checks";
  import { settings } from "../lib/settings.svelte";
  import { formatBytes, tokens } from "../lib/format";
  import { composer } from "../lib/composer.svelte";

  type Att = AttachmentInfo & { path: string; size: number; md?: { path: string; chars: number; tokens: number; warning?: string }; useMd?: boolean; error?: string };

  let {
    draftKey,
    project,
    placeholder,
    busy,
    hint = "",
    onsend,
    text = $bindable(""),
    children,
  }: {
    draftKey: string;
    project: string;
    placeholder: string;
    busy: boolean;
    hint?: string;
    onsend: (text: string) => Promise<boolean>;
    text?: string;
    children?: import("svelte").Snippet;
  } = $props();

  let box: HTMLTextAreaElement;
  let attachments = $state<Att[]>([]);
  let dragging = $state(false);
  let showStructure = $state(false);
  let loaded = $state(false);

  // ---------- draft ----------
  onMount(async () => {
    const d = await api.draft(draftKey).catch(() => "");
    if (d && !text) text = d;
    loaded = true;
  });
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const t = text;
    if (!loaded) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api.saveDraft(draftKey, t).catch(() => {}), 600);
  });

  // ---------- size ----------
  $effect(() => {
    void text;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = Math.min(box.scrollHeight, window.innerHeight * 0.4) + "px";
  });

  // Share what's being typed with the inspector's tips.
  $effect(() => {
    composer.key = draftKey;
    composer.text = text;
    composer.attachments = attachments.map((a) => ({ name: a.name, kind: a.kind, converted: !!a.useMd }));
  });

  // ---------- checks ----------
  const checks = $derived(runChecks(text, attachments.map((a) => ({ ...a, converted: !!a.useMd })), settings.current?.mutedChecks ?? []));

  async function mute(c: Check) {
    const muted = [...(settings.current?.mutedChecks ?? []), c.id];
    await settings.save({ mutedChecks: muted });
  }

  // ---------- structure ----------
  const HEADINGS = ["Goal", "Context", "Constraints", "Done when", "References"];
  function insertHeading(h: string) {
    const start = box.selectionStart ?? text.length;
    const before = text.slice(0, start);
    const sep = before && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "";
    const ins = `${sep}## ${h}\n`;
    text = before + ins + text.slice(start);
    requestAnimationFrame(() => {
      box.focus();
      box.selectionStart = box.selectionEnd = start + ins.length;
    });
  }

  // ---------- attachments ----------
  async function add(files: FileList | File[]) {
    for (const f of Array.from(files)) {
      try {
        const a = await api.attach(project, f);
        attachments = [...attachments, { ...a, name: f.name }];
      } catch (e) {
        attachments = [...attachments, { name: f.name, kind: "other", path: "", size: f.size, error: (e as Error).message }];
      }
    }
  }

  async function convertAll() {
    for (const a of attachments) if ((a.kind === "pdf" || a.kind === "docx") && !a.md && !a.error) await convertOne(a);
  }

  async function convertOne(a: Att) {
    try {
      const md = await api.convert(a.path);
      attachments = attachments.map((x) => (x === a ? { ...x, md, useMd: true } : x));
    } catch (e) {
      attachments = attachments.map((x) => (x === a ? { ...x, error: (e as Error).message } : x));
    }
  }

  function onPaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files;
    if (files?.length) {
      e.preventDefault();
      add(files);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    if (e.dataTransfer?.files.length) add(e.dataTransfer.files);
  }

  /** What's sent: the text, then one @"path" per attachment (the Markdown copy when chosen). */
  function compose(): string {
    const refs = attachments.filter((a) => a.path && !a.error).map((a) => `@"${a.useMd && a.md ? a.md.path : a.path}"`);
    return [text.trim(), refs.join(" ")].filter(Boolean).join("\n\n");
  }

  async function send() {
    const out = compose();
    if (!out || busy) return;
    if (await onsend(out)) {
      text = "";
      attachments = [];
      api.saveDraft(draftKey, "").catch(() => {});
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  }

  const docSize = (a: Att) => (a.md ? `${formatBytes(a.size)} → ${a.md.chars.toLocaleString()} chars, ~${tokens(a.md.tokens)} tokens` : formatBytes(a.size));
</script>

<div class="composer" class:dragging ondragover={(e) => (e.preventDefault(), (dragging = true))} ondragleave={() => (dragging = false)} ondrop={onDrop} role="group" aria-label="Composer">
  {#if showStructure}
    <div class="strip">
      {#each HEADINGS as h}<button class="mono" onclick={() => insertHeading(h)}>+ {h}</button>{/each}
    </div>
  {/if}

  <textarea bind:this={box} bind:value={text} onkeydown={onKey} onpaste={onPaste} rows="2" {placeholder} aria-label={placeholder}></textarea>

  {#if attachments.length}
    <ul class="atts">
      {#each attachments as a (a.name + a.path)}
        <li class:error={!!a.error}>
          <span class="mono name">{a.name}</span>
          {#if a.error}
            <span class="err">{a.error}</span>
          {:else}
            <span class="mono faint">{docSize(a)}</span>
            {#if a.md}
              <label class="mono"><input type="checkbox" bind:checked={a.useMd} /> send Markdown</label>
              {#if a.useMd && a.md.warning}<span class="faint warn">{a.md.warning}</span>{/if}
            {:else if a.kind === "pdf" || a.kind === "docx"}
              <button class="mono link" onclick={() => convertOne(a)}>Convert to Markdown</button>
            {/if}
          {/if}
          <button class="x" aria-label="Remove {a.name}" onclick={() => (attachments = attachments.filter((x) => x !== a))}>×</button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if checks.length}
    <ul class="checks">
      {#each checks as c (c.id)}
        <li>
          <span class="dot" aria-hidden="true"></span>
          {c.message}
          {#if c.action === "convert"}<button class="mono link" onclick={convertAll}>Convert</button>{/if}
          <button class="mono mute" onclick={() => mute(c)} title="Don't show this hint again (Settings can turn it back on)">mute</button>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="row">
    <label class="attach mono" title="Attach files or images (or drop, or paste)">
      + Attach
      <input type="file" multiple onchange={(e) => (add((e.currentTarget as HTMLInputElement).files!), ((e.currentTarget as HTMLInputElement).value = ""))} />
    </label>
    <button class="mono toggle" aria-pressed={showStructure} onclick={() => (showStructure = !showStructure)}>Goal · Context · Done when</button>
    {@render children?.()}
    <span class="hint mono faint">{hint}</span>
    <button class="send" onclick={send} disabled={(!text.trim() && !attachments.length) || busy}>{busy ? "Sending…" : "Send"} <kbd>Ctrl ↵</kbd></button>
  </div>
</div>

<style>
  .composer {
    border-top: 1px solid var(--border);
    padding: 14px 24px 16px;
    background: var(--bg);
    flex-shrink: 0;
  }
  .composer.dragging textarea {
    border-color: var(--accent);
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
    padding: 11px 14px;
    outline: none;
    max-height: 40vh;
  }
  textarea:focus {
    border-color: var(--border-strong);
  }
  .strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
  }
  .strip button {
    font-size: 11px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    padding: 2px 8px;
  }
  .strip button:hover {
    color: var(--text);
    border-color: var(--border-strong);
  }
  .atts,
  .checks {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    display: grid;
    gap: 4px;
  }
  .atts li {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    background: var(--surface);
  }
  .atts li.error {
    border-color: rgba(224, 108, 108, 0.4);
  }
  .name {
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .err {
    color: var(--danger);
  }
  .warn {
    font-size: 11px;
  }
  .atts label {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--muted);
  }
  .x {
    margin-left: auto;
    color: var(--faint);
    padding: 0 4px;
  }
  .checks li {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .checks .dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
    flex-shrink: 0;
  }
  .link {
    font-size: 11px;
    color: var(--text);
    text-decoration: underline;
    text-decoration-color: var(--faint);
  }
  .mute {
    font-size: 10.5px;
    color: var(--faint);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 8px;
  }
  .attach,
  .toggle {
    font-size: 11px;
    color: var(--muted);
    cursor: pointer;
    flex-shrink: 0;
  }
  .attach input {
    display: none;
  }
  .attach:hover,
  .toggle:hover,
  .toggle[aria-pressed="true"] {
    color: var(--text);
  }
  .hint {
    font-size: 11px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .send {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 4px 10px;
    color: var(--text);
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
</style>
