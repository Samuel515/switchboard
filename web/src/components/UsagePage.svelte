<script lang="ts">
  // Tokens by day, project and session, from the transcripts. Tokens, not money: subscription users don't pay per token.
  import { api, type Usage } from "../lib/api";
  import { base, tokens } from "../lib/format";
  import { go } from "../lib/route.svelte";

  let days = $state(30);
  let data = $state<Usage | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const d = days;
    api.usage(d).then((u) => ((data = u), (error = null))).catch((e) => (error = (e as Error).message));
  });

  // Every day in the period, empty ones included, so one busy day doesn't fill the chart.
  const allDays = $derived.by(() => {
    const have = new Map((data?.byDay ?? []).map((d) => [d.day, d]));
    const out: { day: string; output: number; replies: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      out.push(have.get(key) ?? { day: key, output: 0, replies: 0 });
    }
    return out;
  });
  const maxDay = $derived(Math.max(1, ...allDays.map((d) => d.output)));
  const total = $derived((data?.byDay ?? []).reduce((a, d) => ({ output: a.output + d.output, input: a.input + d.input, cached: a.cached + d.cached }), { output: 0, input: 0, cached: 0 }));
  const label = (day: string) => new Date(day + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });
</script>

<div class="bar">
  <span class="title">Usage</span>
  <span class="mono faint">Tokens from your Claude Code transcripts on this computer</span>
  <select bind:value={days} aria-label="Period">
    <option value={7}>7 days</option>
    <option value={30}>30 days</option>
    <option value={90}>90 days</option>
  </select>
</div>

<div class="scroll">
  {#if error}
    <p class="muted pad">{error}</p>
  {:else if data}
    <section>
      <dl class="totals mono">
        <div><dt>Output</dt><dd>{tokens(total.output)}</dd></div>
        <div><dt>Input</dt><dd>{tokens(total.input)}</dd></div>
        <div><dt>Read from cache</dt><dd>{tokens(total.cached)}</dd></div>
      </dl>
      <p class="faint small">Output is what Claude wrote. Input is new context sent; cache reads are context Claude Code re-sent from its cache, which counts much less toward limits.</p>
    </section>

    <section>
      <div class="label">Output by day</div>
      {#if data.byDay.length}
        <div class="chart" role="img" aria-label="Output tokens per day">
          {#each allDays as d (d.day)}
            <div class="col" title="{label(d.day)}: {tokens(d.output)} output, {d.replies} replies">
              <span class="barv" style="height: {(d.output / maxDay) * 100}%"></span>
              <span class="x mono">{label(d.day)}</span>
            </div>
          {/each}
        </div>
      {:else}
        <p class="faint">Nothing in this period.</p>
      {/if}
    </section>

    <section>
      <div class="label">By project</div>
      <table>
        <thead><tr><th>Project</th><th class="num">Sessions</th><th class="num">Output</th><th class="num">Input</th><th class="num">Cache reads</th></tr></thead>
        <tbody>
          {#each data.byProject as p (p.key)}
            <tr>
              <td><button class="link" onclick={() => go.project(p.key)}>{p.path ? base(p.path) : p.key}</button></td>
              <td class="num mono">{p.sessions}</td>
              <td class="num mono">{tokens(p.output)}</td>
              <td class="num mono">{tokens(p.input)}</td>
              <td class="num mono faint">{tokens(p.cached)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>

    <section>
      <div class="label">Biggest sessions</div>
      <table>
        <thead><tr><th>Session</th><th class="num">Output</th><th class="num">Input</th></tr></thead>
        <tbody>
          {#each data.bySession as s (s.id)}
            <tr>
              <td><button class="link" onclick={() => go.session(s.id)}>{s.title ?? s.id}</button> <span class="faint mono small">{s.project ? base(s.project) : ""}</span></td>
              <td class="num mono">{tokens(s.output)}</td>
              <td class="num mono">{tokens(s.input)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  {/if}
</div>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 48px;
    padding: 0 24px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .bar .mono {
    font-size: 11px;
  }
  .bar select {
    margin-left: auto;
    font-size: 12px;
    padding: 3px 6px;
  }
  .scroll {
    overflow-y: auto;
    flex: 1;
  }
  .pad {
    padding: 24px;
  }
  section {
    padding: 18px 24px;
    border-bottom: 1px solid var(--border);
    max-width: 1000px;
  }
  .label {
    margin-bottom: 12px;
  }
  .totals {
    display: flex;
    gap: 40px;
    margin: 0;
  }
  .totals dt {
    font-size: 11px;
    color: var(--faint);
  }
  .totals dd {
    margin: 2px 0 0;
    font-size: 20px;
  }
  .small {
    font-size: 11.5px;
    margin: 10px 0 0;
  }
  .chart {
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 160px;
    padding-bottom: 18px;
  }
  .col {
    flex: 1;
    min-width: 0;
    max-width: 36px;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    position: relative;
  }
  .barv {
    display: block;
    background: var(--muted);
    border-radius: 2px 2px 0 0;
    min-height: 1px;
  }
  .col:hover .barv {
    background: var(--accent);
  }
  .x {
    position: absolute;
    bottom: -16px;
    left: 0;
    font-size: 9.5px;
    color: var(--faint);
    white-space: nowrap;
  }
  .col:not(:first-child):not(:last-child) .x {
    display: none;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  th {
    text-align: left;
    font: 500 11px var(--mono);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
    padding: 4px 8px 6px 0;
    border-bottom: 1px solid var(--border);
  }
  td {
    padding: 6px 8px 6px 0;
    border-bottom: 1px solid var(--border);
  }
  .num {
    text-align: right;
  }
  .link {
    color: var(--text);
    text-align: left;
  }
  .link:hover {
    text-decoration: underline;
  }
</style>
