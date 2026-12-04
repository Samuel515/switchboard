<script lang="ts">
  import { onMount } from "svelte";

  let {
    title,
    body,
    confirm,
    cancel = "Cancel",
    danger = false,
    onconfirm,
    oncancel,
  }: { title: string; body: string; confirm: string; cancel?: string; danger?: boolean; onconfirm: () => void; oncancel: () => void } = $props();
  let btn: HTMLButtonElement;
  onMount(() => btn.focus());
</script>

<!-- Escape closes the dialog even when focus has left it (e.g. after a disabled button). -->
<svelte:window onkeydown={(e) => e.key === "Escape" && oncancel()} />

<div class="backdrop" role="presentation" onclick={oncancel}></div>
<div class="dialog" role="alertdialog" aria-labelledby="cf-title" aria-describedby="cf-body" tabindex="-1">
  <h2 id="cf-title">{title}</h2>
  <p id="cf-body">{body}</p>
  <div class="actions">
    <button class="secondary" bind:this={btn} onclick={oncancel}>{cancel}</button>
    <button class="primary" class:danger onclick={onconfirm}>{confirm}</button>
  </div>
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
    top: 22vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(460px, calc(100vw - 32px));
    background: var(--raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-panel);
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
    padding: 18px 18px 14px;
    z-index: 11;
  }
  h2 {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 8px;
  }
  p {
    margin: 0 0 16px;
    color: var(--muted);
    line-height: 1.5;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  button {
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 5px 12px;
  }
  .secondary {
    color: var(--muted);
  }
  .primary {
    color: var(--text);
    background: var(--surface);
  }
  .primary.danger {
    color: var(--danger);
  }
</style>
