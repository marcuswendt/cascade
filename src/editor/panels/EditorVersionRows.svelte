<script lang="ts">
  /** Saved versions as rows: open, rename, fork, reorder and delete. Reorder and
   *  delete are optional in a storage adapter, and disabled when it lacks them. */
  import { tick } from 'svelte';
  import type { EditorStorageAdapter, EditorVersionInfo } from '../../../packages/contracts/src/index.js';

  export let adapter: EditorStorageAdapter;
  export let versions: readonly EditorVersionInfo[];
  /** The version the scene was last saved to or opened from. */
  export let current: string | undefined = undefined;
  export let error = '';
  /** Runs one change and refreshes `versions`; false when it failed, with `error` set. */
  export let run: (change: (adapter: EditorStorageAdapter) => Promise<unknown>) => Promise<boolean>;
  export let onOpen: (id: string) => void;
  export let onFork: (id: string) => void;
  export let onRemoved: (version: EditorVersionInfo) => void = () => {};

  let rows: HTMLUListElement;
  let queue: Promise<boolean> = Promise.resolve(true);
  let moving = false;
  let announcement = '';
  let renaming: string | null = null;
  let draft = '';
  let confirming: string | null = null;
  let dragging: string | null = null;
  let dropAt: number | null = null;

  $: canMove = Boolean(adapter.move);
  $: canRemove = Boolean(adapter.remove);

  const nameOf = (version: EditorVersionInfo) => version.label ?? new Date(version.savedAt).toLocaleString();

  /** Changes run one after another, so a slow store never has two at once. */
  function change(action: (adapter: EditorStorageAdapter) => Promise<unknown>): Promise<boolean> {
    announcement = '';
    queue = queue.then(() => run(action));
    return queue;
  }

  /** Focuses a row's name, unless a rename has started since: that would close its field. */
  async function focusRow(index: number) {
    await tick();
    if (renaming === null) rows?.children[index]?.querySelector<HTMLElement>('.name')?.focus();
  }

  async function move(id: string, index: number) {
    const version = versions.find(candidate => candidate.id === id);
    // A held key repeats faster than a store answers, and its index would be out of date.
    if (moving || !canMove || !version || index < 0 || index >= versions.length || versions[index].id === id) return;
    moving = true;
    const moved = await change(async target => target.move?.(id, index));
    moving = false;
    if (!moved) return;
    announcement = `${nameOf(version)} moved to ${index + 1} of ${versions.length}`;
    await focusRow(index);
  }

  async function remove(version: EditorVersionInfo, index: number) {
    if (confirming !== version.id) { confirming = version.id; return; }
    confirming = null;
    if (!await change(async target => target.remove?.(version.id))) return;
    onRemoved(version);
    announcement = `${nameOf(version)} deleted`;
    await focusRow(Math.min(index, versions.length - 1));
  }

  function startRename(version: EditorVersionInfo) {
    draft = version.label ?? '';
    renaming = version.id;
  }

  async function commitRename(version: EditorVersionInfo) {
    if (renaming !== version.id) return;
    renaming = null;
    const label = draft.trim() || null;
    if (label !== (version.label ?? null)) await change(target => target.label(version.id, label));
  }

  function renameKey(event: KeyboardEvent, version: EditorVersionInfo, index: number) {
    event.stopPropagation();
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    if (event.key === 'Enter') void commitRename(version);
    else renaming = null;
    void focusRow(index);
  }

  function rowKey(event: KeyboardEvent, version: EditorVersionInfo, index: number) {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (event.altKey && step) void move(version.id, index + step);
    else if (event.key === 'F2') startRename(version);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function dragOver(event: DragEvent, index: number) {
    if (dragging === null) return;
    event.preventDefault();
    dropAt = index;
  }

  function drop(event: DragEvent, index: number) {
    if (dragging === null) return;
    event.preventDefault();
    event.stopPropagation();
    const id = dragging;
    endDrag();
    void move(id, index);
  }

  function endDrag() {
    dragging = null;
    dropAt = null;
  }

  function focusAndSelect(input: HTMLInputElement) {
    input.focus();
    input.select();
  }
</script>

{#if error}<p class="error" role="alert">{error}</p>{/if}
<ul bind:this={rows} aria-label="Saved versions">
  {#each versions as version, index (version.id)}
    {@const name = nameOf(version)}
    <li
      class:on={version.id === current}
      class:drop={dropAt === index && dragging !== version.id}
      draggable={canMove && renaming !== version.id}
      on:dragstart={(event) => { dragging = version.id; event.dataTransfer?.setData('text/plain', name); }}
      on:dragover={(event) => dragOver(event, index)}
      on:drop={(event) => drop(event, index)}
      on:dragend={endDrag}
    >
      {#if renaming === version.id}
        <input class="name" aria-label="Rename {name}" placeholder="No name" bind:value={draft} use:focusAndSelect
          on:keydown={(event) => renameKey(event, version, index)} on:blur={() => commitRename(version)} />
      {:else}
        <button class="name" title={canMove ? 'Open. Alt+Up or Alt+Down moves it, F2 renames it' : 'Open. F2 renames it'}
          on:click={() => onOpen(version.id)} on:keydown={(event) => rowKey(event, version, index)}>{name}</button>
      {/if}
      <span>{version.line}</span>
      <button class="chip" aria-label="Rename {name}" on:click={() => startRename(version)}>Rename</button>
      <button class="chip" aria-label="Fork {name}" on:click={() => onFork(version.id)}>Fork</button>
      <button class="chip" aria-label={confirming === version.id ? `Confirm delete ${name}` : `Delete ${name}`}
        disabled={!canRemove} title={canRemove ? '' : 'This storage cannot delete versions'}
        on:click={() => remove(version, index)} on:blur={() => { confirming = null; }}>{confirming === version.id ? 'Delete?' : 'Delete'}</button>
    </li>
  {/each}
</ul>
<p class="status" aria-live="polite">{announcement}</p>

<style>
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; gap: 4px; align-items: baseline; border-top: 2px solid transparent; }
  li.drop { border-top-color: var(--editor-accent, var(--border-strong)); }
  li.on .name { color: var(--editor-accent, var(--text-primary)); }
  .name { flex: 1; min-width: 0; padding: 2px 0; overflow: hidden; text-align: left; text-overflow: ellipsis; white-space: nowrap; color: inherit; background: none; border: none; cursor: pointer; }
  input.name { background: var(--bg-panel); outline: 1px solid var(--border-strong); cursor: text; }
  .chip { font-size: 10px; padding: 2px 8px; background: none; border: 1px solid var(--border-subtle); border-radius: 3px; color: var(--text-tertiary); cursor: pointer; }
  .chip:hover:not(:disabled) { color: var(--text-primary); border-color: var(--editor-accent, var(--border-strong)); }
  .chip:disabled { opacity: 0.4; cursor: default; }
  span, p { margin: 2px 0; font-size: 10px; color: var(--text-disabled); }
  .error { color: var(--text-primary); }
  .status:empty { display: none; }
</style>
