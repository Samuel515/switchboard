<script lang="ts">
  import type { Turn } from "../lib/api";
  import { clock, model, tokens } from "../lib/format";
  import { md } from "../lib/markdown";
  import ToolRow from "./ToolRow.svelte";

  let { turn, sessionId, highlighted, tag, ontag, root }: { turn: Turn; sessionId: string; highlighted: boolean; tag?: string; ontag?: () => void; root?: string } = $props();
  let openThinking = $state<Record<number, boolean>>({});

</script>

<article class="turn {turn.kind}" class:hl={highlighted} data-uuid={turn.uuid}>
  <div class="gutter mono">
    <span class="time">{clock(turn.ts)}</span>
    <span class="who">{turn.kind === "user" ? "you" : turn.kind === "assistant" ? "claude" : ""}</span>
    {#if tag}<button class="tag" onclick={ontag} title="Open this session">{tag}</button>{/if}
  </div>
  <div class="body">
    {#if turn.kind === "user"}
      {#if turn.command}
        <div class="command mono">{turn.command.name} <span class="muted">{turn.command.args}</span></div>
      {:else}
        <div class="prose user-text">{@html md(turn.text, { breaks: true })}</div>
      {/if}
      {#if turn.images}<div class="mono faint note">{turn.images} image{turn.images > 1 ? "s" : ""} attached</div>{/if}
    {:else if turn.kind === "assistant"}
      {#each turn.parts as part, i}
        {#if part.t === "text"}
          <div class="prose">{@html md(part.text)}</div>
        {:else if part.t === "thinking"}
          <button class="thinking mono" onclick={() => (openThinking[i] = !openThinking[i])} aria-expanded={!!openThinking[i]}>
            <span class="caret">{openThinking[i] ? "▾" : "▸"}</span> Thinking
          </button>
          {#if openThinking[i]}<div class="prose thought">{@html md(part.text)}</div>{/if}
        {:else}
          <ToolRow tool={part.tool} {sessionId} {root} />
        {/if}
      {/each}
      {#if turn.model || turn.context}
        <div class="meta mono faint">{model(turn.model)}{turn.context ? ` · ${tokens(turn.context)} context` : ""}</div>
      {/if}
    {:else}
      <div class="event mono">{turn.text}</div>
    {/if}
  </div>
</article>

<style>
  .turn {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 16px;
    padding: 12px 32px 12px 16px;
    max-width: 1040px;
    content-visibility: auto;
    contain-intrinsic-size: auto 120px;
    border-left: 2px solid transparent;
  }
  .turn.hl {
    border-left-color: var(--accent);
    background: var(--surface);
  }
  .turn.user {
    margin-top: 16px;
  }
  .gutter {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    font-size: 11px;
    color: var(--faint);
    padding-top: 2px;
    line-height: 1.5;
  }
  .who {
    color: var(--muted);
  }
  .tag {
    margin-top: 2px;
    max-width: 76px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--accent);
    font: inherit;
  }
  .tag:hover {
    text-decoration: underline;
  }
  .user .who {
    color: var(--text);
  }
  .body {
    min-width: 0;
    display: grid;
    gap: 8px;
  }
  .user-text {
    color: var(--text);
  }
  .command {
    font-size: 12.5px;
  }
  .note,
  .meta {
    font-size: 11px;
  }
  .thinking {
    justify-self: start;
    font-size: 12px;
    color: var(--faint);
  }
  .thinking:hover {
    color: var(--muted);
  }
  .caret {
    display: inline-block;
    width: 10px;
  }
  .thought {
    color: var(--muted);
    border-left: 1px solid var(--border);
    padding-left: 12px;
    font-size: 13px;
  }
  .event {
    font-size: 12px;
    color: var(--muted);
    border-top: 1px dashed var(--border);
    padding-top: 6px;
    white-space: pre-wrap;
  }
</style>
