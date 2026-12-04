<script lang="ts">
  // Add a folder as a project, or make a group of folders that share one session.
  // Browsers can't open a folder picker for a local path, so paths are typed and checked by the server.
  import { onMount } from "svelte";
  import { api, type Project } from "../lib/api";
  import { base } from "../lib/format";
  import { go } from "../lib/route.svelte";

  let { projects, sections, onclose, onchanged }: { projects: Project[]; sections: string[]; onclose: () => void; onchanged: () => void } = $props();

  let tab = $state<"folder" | "group">("folder");
  let path = $state("");
  let name = $state("");
  let alias = $state("");
  let section = $state("");
  let primary = $state("");
  let others = $state<Record<string, boolean>>({});
  let extra = $state("");
  let error = $state<string | null>(null);
  let busy = $state(false);
  let first = $state<HTMLInputElement>();
  // Focus the first field of whichever tab is showing.
  $effect(() => {
    void tab;
    first?.focus();
  });



  async function addFolder() {
    busy = true;
    error = null;
    try {
      const p = await api.addFolder(path);
      onchanged();
      onclose();
      go.project(p.key);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function addGroup() {
    busy = true;
    error = null;
    try {
      const dirs = [...projects.filter((p) => others[p.key] && p.path !== primary).map((p) => p.path), ...extra.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)];
      const g = await api.saveGroup({ name, alias, primary, dirs, section });
      onchanged();
      onclose();
      go.group(g.id);
    } catch (e) {
      error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<!-- Escape closes the dialog even when focus has left it (e.g. after a disabled button). -->
<svelte:window onkeydown={(e) => e.key === "Escape" && onclose()} />

<div class="backdrop" role="presentation" onclick={onclose}></div>
<div class="dialog" role="dialog" aria-label="Add a folder or group" tabindex="-1">
  <div class="tabs" role="tablist">
    <button role="tab" aria-selected={tab === "folder"} onclick={() => (tab = "folder")}>Folder</button>
    <button role="tab" aria-selected={tab === "group"} onclick={() => (tab = "group")}>Group</button>
  </div>

  {#if tab === "folder"}
    <form onsubmit={(e) => (e.preventDefault(), addFolder())}>
      <p class="muted">Add a project folder that has no Claude Code sessions yet. Paste its full path.</p>
      <input bind:this={first} class="mono wide" bind:value={path} placeholder="C:\Users\you\projects\my-app" aria-label="Folder path" />
      <div class="actions">
        <button type="button" onclick={onclose}>Cancel</button>
        <button type="submit" class="primary" disabled={!path.trim() || busy}>Add folder</button>
      </div>
    </form>
  {:else}
    <form onsubmit={(e) => (e.preventDefault(), addGroup())}>
      <p class="muted">One session that can see several folders, for work that spans them. Claude starts in the first folder; the others are added to it.</p>
      <div class="row">
        <label>Name <input bind:this={first} bind:value={name} placeholder="Shop (all)" maxlength="60" /></label>
        <label>Alias <input class="mono" bind:value={alias} placeholder="vp-all" maxlength="32" /></label>
        <label>Section <input bind:value={section} list="add-sections" placeholder="Client work" maxlength="40" /></label>
        <datalist id="add-sections">{#each sections as s}<option value={s}></option>{/each}</datalist>
      </div>
      <label class="block"
        >Starts in
        <select bind:value={primary}>
          <option value="" disabled>Choose a folder</option>
          {#each projects as p (p.key)}<option value={p.path}>{base(p.path)} · {p.path}</option>{/each}
        </select>
      </label>
      <div class="block">
        Also add
        <ul>
          {#each projects.filter((p) => p.path !== primary) as p (p.key)}
            <li><label><input type="checkbox" bind:checked={others[p.key]} /> {base(p.path)} <span class="mono faint">{p.path}</span></label></li>
          {/each}
        </ul>
        <textarea class="mono" bind:value={extra} rows="2" placeholder="Other folders, one path per line"></textarea>
      </div>
      <div class="actions">
        <button type="button" onclick={onclose}>Cancel</button>
        <button type="submit" class="primary" disabled={!name.trim() || !primary || busy}>Create group</button>
      </div>
    </form>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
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
    top: 12vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(620px, calc(100vw - 32px));
    max-height: 76vh;
    overflow-y: auto;
    background: var(--raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-panel);
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5);
    padding: 14px 18px 16px;
    z-index: 11;
  }
  .tabs {
    display: flex;
    gap: 4px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--border);
  }
  .tabs button {
    padding: 6px 10px;
    color: var(--muted);
    border-bottom: 1px solid transparent;
    margin-bottom: -1px;
  }
  .tabs button[aria-selected="true"] {
    color: var(--text);
    border-bottom-color: var(--accent);
  }
  p {
    margin: 0 0 12px;
    line-height: 1.5;
  }
  .wide {
    width: 100%;
  }
  .row {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .row label,
  .block {
    display: grid;
    gap: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  .row input {
    width: 170px;
  }
  .block {
    margin-bottom: 12px;
  }
  select {
    width: 100%;
  }
  ul {
    list-style: none;
    margin: 4px 0 8px;
    padding: 0;
    max-height: 180px;
    overflow-y: auto;
    border: 1px solid var(--border);
    border-radius: var(--r-control);
  }
  li label {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 4px 8px;
    color: var(--text);
    font-size: 12.5px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  li .mono {
    font-size: 11px;
  }
  textarea {
    width: 100%;
    resize: vertical;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-control);
    color: var(--text);
    padding: 6px 8px;
    font-size: 12px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .actions button {
    border: 1px solid var(--border-strong);
    border-radius: var(--r-control);
    padding: 5px 12px;
    color: var(--muted);
  }
  .actions .primary {
    color: var(--text);
    background: var(--surface);
  }
  .actions button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .error {
    color: var(--danger);
    margin: 10px 0 0;
  }
</style>
