<script lang="ts">
  // The raw terminal: everything Claude Code draws, and keystrokes straight to it.
  // xterm loads only when this opens.
  import { onMount } from "svelte";
  import { socket } from "../lib/api";
  import "@xterm/xterm/css/xterm.css";

  let { id, onclose }: { id: string; onclose: () => void } = $props();
  let host: HTMLDivElement;
  let note = $state("");

  onMount(() => {
    let disposed = false;
    let cleanup = () => {};
    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (disposed) return;
      const term = new Terminal({
        fontFamily: '"IBM Plex Mono", Consolas, monospace',
        fontSize: 12.5,
        lineHeight: 1.15,
        cursorBlink: true,
        scrollback: 5000,
        allowProposedApi: true,
        theme: {
          background: "#0B0C0E",
          foreground: "#E4E6EA",
          cursor: "#E5A13A",
          selectionBackground: "#3a3f48",
          black: "#16191E",
          brightBlack: "#5C636E",
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host);
      const sendSize = () => {
        try {
          fit.fit();
        } catch {}
        socket.send({ type: "resize", id, cols: term.cols, rows: term.rows });
      };
      const off = socket.on((m) => {
        if (m.id !== id) return;
        if (m.type === "term-reset") {
          term.reset();
          term.write(String(m.data ?? ""));
          note = m.data ? "" : "Nothing to show yet.";
          sendSize();
        } else if (m.type === "term") term.write(String(m.data));
      });
      const offOpen = socket.onOpen(() => socket.send({ type: "attach", id }));
      const input = term.onData((d) => socket.send({ type: "input", id, data: d }));
      const ro = new ResizeObserver(() => sendSize());
      ro.observe(host);
      term.focus();
      cleanup = () => {
        socket.send({ type: "detach" });
        off();
        offOpen();
        input.dispose();
        ro.disconnect();
        term.dispose();
      };
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  });
</script>

<section class="drawer" aria-label="Terminal">
  <header>
    <span class="label">Terminal</span>
    <span class="hint mono faint">Keys go straight to Claude Code · Ctrl+` to close</span>
    <button class="close mono" onclick={onclose} aria-label="Close terminal">Close</button>
  </header>
  {#if note}<p class="note mono faint">{note}</p>{/if}
  <div class="host" bind:this={host}></div>
</section>

<style>
  .drawer {
    display: flex;
    flex-direction: column;
    height: 46%;
    min-height: 200px;
    border-top: 1px solid var(--border-strong);
    background: var(--bg);
    flex-shrink: 0;
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--border);
  }
  .hint {
    font-size: 11px;
  }
  .close {
    margin-left: auto;
    font-size: 11px;
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    padding: 2px 8px;
  }
  .host {
    flex: 1;
    min-height: 0;
    padding: 6px 0 0 10px;
  }
  .note {
    margin: 8px 12px 0;
    font-size: 11.5px;
  }
</style>
