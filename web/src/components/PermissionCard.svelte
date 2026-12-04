<script lang="ts">
  import { api, type PendingPermission } from "../lib/api";

  let { id, p, onterminal }: { id: string; p: PendingPermission; onterminal: () => void } = $props();
  let open = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function decide(d: "allow" | "always" | "deny") {
    busy = true;
    error = null;
    try {
      await api.permission(id, p.reqId, d);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="card" role="group" aria-label="Permission request">
  <div class="top">
    <span class="dot" aria-hidden="true"></span>
    <span>Claude wants to use <strong>{p.tool}</strong></span>
    <button class="details mono" onclick={() => (open = !open)} aria-expanded={open}>{open ? "Hide" : "Details"}</button>
  </div>
  {#if p.summary}<pre class="summary">{p.summary}</pre>{/if}
  {#if open}<pre class="input">{JSON.stringify(p.input, null, 2)}</pre>{/if}
  <div class="actions">
    <button class="primary" onclick={() => decide("allow")} disabled={busy}>Allow once</button>
    {#if p.always}
      <button onclick={() => decide("always")} disabled={busy} title="Only for this session. Nothing is saved to your settings.">Always allow {p.always} this session</button>
    {/if}
    <button class="deny" onclick={() => decide("deny")} disabled={busy}>Deny</button>
    <button class="link mono" onclick={onterminal}>Answer in terminal</button>
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<style>
  .card {
    margin: 0 20px 10px;
    border: 1px solid var(--border-strong);
    border-left: 2px solid var(--accent);
    border-radius: var(--r-panel);
    background: var(--surface);
    padding: 10px 12px;
    flex-shrink: 0;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  strong {
    font-weight: 600;
  }
  .details {
    margin-left: auto;
    font-size: 11px;
    color: var(--muted);
  }
  pre {
    margin: 8px 0 0;
    font: 12px/1.5 var(--mono);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    padding: 6px 8px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 220px;
    overflow: auto;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .actions button {
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 4px 10px;
    font-size: 12.5px;
    color: var(--text);
  }
  .actions .primary {
    background: var(--raised);
  }
  .actions .deny {
    color: var(--danger);
  }
  .actions .link {
    border: 0;
    color: var(--muted);
    font-size: 11.5px;
    margin-left: auto;
  }
  .error {
    color: var(--danger);
    margin: 8px 0 0;
    font-size: 12px;
  }
</style>
