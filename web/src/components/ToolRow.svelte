<script lang="ts">
  import { api, type ToolView } from "../lib/api";
  import { diffLines } from "../lib/diff";

  let { tool, sessionId, root }: { tool: ToolView; sessionId: string; root?: string } = $props();
  // Paths inside the project are shown relative to it.
  const summary = $derived.by(() => {
    const s = tool.summary;
    if (!root) return s;
    const r = root.replace(/[\\/]+$/, "");
    return s.toLowerCase().startsWith(r.toLowerCase()) && /^[\\/]/.test(s.slice(r.length)) ? s.slice(r.length + 1) : s;
  });
  let open = $state(false);
  let full = $state<string | null>(null);

  const s = (v: unknown) => (typeof v === "string" ? v : "");
  const edits = $derived.by(() => {
    if (tool.name === "Edit") return [{ a: s(tool.input.old_string), b: s(tool.input.new_string) }];
    if (tool.name === "MultiEdit" && Array.isArray(tool.input.edits))
      return (tool.input.edits as Record<string, unknown>[]).map((e) => ({ a: s(e.old_string), b: s(e.new_string) }));
    if (tool.name === "Write") return [{ a: "", b: s(tool.input.content) }];
    return null;
  });
  const output = $derived(full ?? tool.result?.text ?? "");
  const pending = $derived(!tool.result);

  async function showAll() {
    full = (await api.tool(sessionId, tool.id)).text;
  }
</script>

<div class="tool" class:error={tool.result?.isError}>
  <button class="line mono" onclick={() => (open = !open)} aria-expanded={open}>
    <span class="caret">{open ? "▾" : "▸"}</span>
    <span class="name">{tool.name}</span>
    <span class="summary" title={tool.summary}>{summary}</span>
    {#if tool.stat}<span class="stat"><span class="add">+{tool.stat.add}</span> <span class="del">−{tool.stat.del}</span></span>{/if}
    {#if tool.result?.isError}<span class="err">error</span>{/if}
    {#if pending}<span class="faint">no result</span>{/if}
  </button>

  {#if open}
    <div class="detail">
      {#if edits}
        {#each edits as e}
          <pre class="diff">{#each diffLines(e.a, e.b) as l}<span class="d{l.op === '+' ? 'a' : l.op === '-' ? 'd' : 'c'}">{l.op} {l.text}
</span>{/each}</pre>
        {/each}
      {:else}
        <pre class="input">{JSON.stringify(tool.input, null, 2)}</pre>
      {/if}
      {#if tool.result && (output || tool.result.images)}
        <div class="label">Output</div>
        <pre class="output">{output}{#if tool.result.images}{"\n"}[{tool.result.images} image{tool.result.images > 1 ? "s" : ""}]{/if}</pre>
        {#if tool.result.truncated && full === null}
          <button class="more mono" onclick={showAll}>Show all output</button>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .tool {
    min-width: 0;
  }
  .line {
    display: flex;
    align-items: baseline;
    gap: 8px;
    width: 100%;
    text-align: left;
    font-size: 12px;
    color: var(--muted);
    padding: 1px 0;
  }
  .line:hover {
    color: var(--text);
  }
  .caret {
    width: 10px;
    flex-shrink: 0;
    color: var(--faint);
  }
  .name {
    color: var(--text);
    min-width: 72px;
    flex-shrink: 0;
  }
  .summary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .stat {
    flex-shrink: 0;
  }
  .add {
    color: var(--success);
  }
  .del,
  .err {
    color: var(--danger);
  }
  .detail {
    margin: 6px 0 4px 18px;
    display: grid;
    gap: 6px;
  }
  pre {
    margin: 0;
    font: 12px/1.5 var(--mono);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-panel);
    padding: 8px 10px;
    overflow: auto;
    max-height: 420px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .error .output {
    border-color: rgba(224, 108, 108, 0.35);
  }
  .diff {
    white-space: pre;
    padding: 6px 0;
  }
  .diff span {
    display: block;
    padding: 0 10px;
  }
  .da {
    background: rgba(95, 179, 124, 0.1);
    color: #b9e3c6;
  }
  .dd {
    background: rgba(224, 108, 108, 0.1);
    color: #f0b8b8;
  }
  .dc {
    color: var(--muted);
  }
  .more {
    justify-self: start;
    font-size: 11.5px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    padding: 3px 8px;
  }
</style>
