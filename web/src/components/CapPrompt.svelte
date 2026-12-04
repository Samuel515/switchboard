<script lang="ts">
  import { api } from "../lib/api";
  import { base } from "../lib/format";
  import { capPrompt, live } from "../lib/live.svelte";

  let stopping = $state<string | null>(null);
  const p = $derived(capPrompt.current!);

  async function stopAndRetry(id: string) {
    stopping = id;
    await api.stop(id).catch(() => {});
    // Wait for it to exit, then retry what the user asked for.
    for (let i = 0; i < 40 && live.byId[id]; i++) await new Promise((r) => setTimeout(r, 250));
    stopping = null;
    const retry = p.retry;
    capPrompt.current = null;
    retry();
  }
</script>

<!-- Escape closes the dialog even when focus has left it (e.g. after a disabled button). -->
<svelte:window onkeydown={(e) => e.key === "Escape" && (capPrompt.current = null)} />

<div class="backdrop" role="presentation" onclick={() => (capPrompt.current = null)}></div>
<div class="dialog" role="dialog" aria-label="Too many live sessions" tabindex="-1">
  <h2>{p.message}</h2>
  {#if p.idle.length}
    <p>Stop one that's waiting for you:</p>
    <ul>
      {#each p.idle as l (l.id)}
        <li>
          <span class="mono">{base(l.cwd)}</span>
          <span class="mono faint">{l.id.slice(0, 8)}</span>
          <button class="mono" onclick={() => stopAndRetry(l.id)} disabled={!!stopping}>{stopping === l.id ? "Stopping…" : "Stop"}</button>
        </li>
      {/each}
    </ul>
  {:else}
    <p>All of them are busy. Wait for one to finish, or stop one from its page.</p>
  {/if}
  <div class="actions"><button class="mono" onclick={() => (capPrompt.current = null)}>Cancel</button></div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.45);
    z-index: 10;
  }
  .dialog {
    position: fixed;
    top: 20vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(480px, calc(100vw - 32px));
    background: var(--raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-panel);
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
    padding: 18px;
    z-index: 11;
  }
  h2 {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 8px;
  }
  p {
    color: var(--muted);
    margin: 0 0 10px;
  }
  ul {
    list-style: none;
    margin: 0 0 14px;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  li {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-control);
  }
  li button {
    margin-left: auto;
  }
  button {
    font-size: 11.5px;
    color: var(--muted);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 3px 10px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
  }
</style>
