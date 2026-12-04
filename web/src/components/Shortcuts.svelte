<script lang="ts">
  let { onclose }: { onclose: () => void } = $props();

  const KEYS: [string, string][] = [
    ["Ctrl K", "Command palette: projects, groups, sessions, commands"],
    ["Ctrl Shift F", "Search every session"],
    ["Ctrl F", "Find in this session"],
    ["Ctrl Enter", "Send (or start a session, on a project page)"],
    ["Ctrl 1 … 9", "Jump to the first nine sidebar items"],
    ["Alt ↑ / ↓", "Previous or next session in this project"],
    ["Ctrl `", "Show or hide the terminal"],
    ["Ctrl .", "Show or hide the session panel"],
    ["Esc", "Close a dialog, search or find"],
    ["?", "This list"],
  ];
</script>

<svelte:window onkeydown={(e) => e.key === "Escape" && onclose()} />

<div class="backdrop" role="presentation" onclick={onclose}></div>
<div class="dialog" role="dialog" aria-label="Keyboard shortcuts">
  <h2>Keyboard shortcuts</h2>
  <dl>
    {#each KEYS as [k, what]}
      <dt><kbd>{k}</kbd></dt>
      <dd>{what}</dd>
    {/each}
  </dl>
  <p class="faint">Start a workspace message with <span class="mono">@alias</span> to send it to that project or group.</p>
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
    top: 14vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(520px, calc(100vw - 32px));
    background: var(--raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-panel);
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
    padding: 20px 22px;
    z-index: 11;
  }
  h2 {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 14px;
  }
  dl {
    display: grid;
    grid-template-columns: 120px 1fr;
    gap: 8px 16px;
    margin: 0 0 14px;
  }
  dd {
    margin: 0;
    color: var(--muted);
  }
  kbd {
    font: 11.5px var(--mono);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: 3px;
    padding: 1px 6px;
  }
  p {
    margin: 0;
    font-size: 12px;
  }
</style>
