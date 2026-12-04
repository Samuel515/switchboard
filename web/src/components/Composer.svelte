<script lang="ts">
  import type { LiveInfo } from "../lib/api";

  let { live, busy, onsend }: { live: LiveInfo | null; busy: boolean; onsend: (text: string) => Promise<boolean> } = $props();
  let text = $state("");
  let box: HTMLTextAreaElement;

  // Grow with the text, up to a cap.
  $effect(() => {
    void text;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = Math.min(box.scrollHeight, window.innerHeight * 0.4) + "px";
  });

  async function send() {
    const t = text.trim();
    if (!t || busy) return;
    if (await onsend(t)) text = "";
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  }

  const hint = $derived(
    !live
      ? "Sending resumes this session"
      : live.state === "running"
        ? "Claude is working. Your message is sent when it's ready."
        : live.permission
          ? "Answer the permission request first. Your message waits until then."
          : live.state === "needs-you"
            ? "Answer Claude in the terminal first. Your message waits until then."
          : live.state === "starting"
            ? "Starting. Your message is sent when Claude is ready."
            : "",
  );
</script>

<div class="composer">
  <textarea bind:this={box} bind:value={text} onkeydown={onKey} rows="2" placeholder="Message Claude" aria-label="Message Claude"></textarea>
  <div class="row">
    <span class="hint mono faint">{hint}{live?.queued ? ` · ${live.queued} queued` : ""}</span>
    <button class="send" onclick={send} disabled={!text.trim() || busy}>
      {busy ? "Sending…" : "Send"} <kbd>Ctrl ↵</kbd>
    </button>
  </div>
</div>

<style>
  .composer {
    border-top: 1px solid var(--border);
    padding: 10px 20px 12px;
    background: var(--bg);
    flex-shrink: 0;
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
    padding: 9px 12px;
    outline: none;
    max-height: 40vh;
  }
  textarea:focus {
    border-color: var(--border-strong);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 8px;
  }
  .hint {
    font-size: 11px;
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
