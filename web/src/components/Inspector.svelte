<script lang="ts">
  import type { Session } from "../lib/api";
  import { day, model, tokens } from "../lib/format";

  let { session, files }: { session: Session; files: string[] } = $props();
  const rel = (f: string) => {
    const root = session.project.toLowerCase();
    return f.toLowerCase().startsWith(root) ? f.slice(root.length).replace(/^[\\/]/, "") : f;
  };
  const ENTRY: Record<string, string> = { "claude-vscode": "VS Code", "claude-desktop": "Desktop app", cli: "Terminal" };
</script>

<aside>
  <section>
    <div class="label">Context</div>
    <div class="big mono">{tokens(session.context_tokens)}</div>
    <div class="faint small">tokens in the last request</div>
  </section>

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
    padding: 14px 14px;
    border-bottom: 1px solid var(--border);
  }
  .label {
    margin-bottom: 8px;
  }
  .big {
    font-size: 18px;
  }
  .small {
    font-size: 11.5px;
    margin: 2px 0 0;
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
