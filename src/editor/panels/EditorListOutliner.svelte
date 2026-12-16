<script lang="ts">
  /**
   * One `editor.lists` entry as rows: its fixed entries, then its items. Every
   * action is one undo step and one write of the list's whole text.
   */
  import { tick } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { EditorListFixed } from '../../../packages/contracts/src/index.js';
  import { fieldDefault, findField, type ListItem } from '../lists/listFields';
  import { addItem, duplicateItem, itemIdOf, moveItem, removeItem, renameItem, setItemShown, type Items } from '../lists/listItems';
  import { addedItemId, editList, itemIndex, itemLabel, selectionAfterEdit, type ListView } from '../lists/listSession';
  import { editorSelection } from '../stores/editorSelection';
  import EditorListRepair from './EditorListRepair.svelte';

  export let graph: Graph;
  export let view: ListView;
  /** The fixed entries to list: the owner leaves out those whose `visibleWhen` fails. */
  export let fixed: readonly EditorListFixed[] = [];
  export let recordHistory: () => void;
  /** The graph was written: the owner reads the list again. */
  export let onWritten: () => void;

  let rows: HTMLUListElement;
  let announcement = '';
  let renaming: number | null = null;
  let draft = '';
  let dragFrom: number | null = null;
  let dropAt: number | null = null;

  $: list = view.list;
  $: items = view.parsed.ok ? view.parsed.items : [];
  $: selectedId = $editorSelection?.nodeId === list.node && $editorSelection.prop === list.prop ? $editorSelection.itemId : null;
  $: selected = itemIndex(list, items, selectedId);
  $: full = items.length >= (list.max ?? Infinity);

  const select = (itemId: string | null) =>
    editorSelection.set(itemId === null ? null : { nodeId: list.node, prop: list.prop, itemId });

  function run(edit: (items: Items) => Items, selectAdded = false): Items | null {
    const result = editList(graph, list, edit, recordHistory);
    if (!result) return null;
    const { before, after } = result;
    if (selectAdded) select(addedItemId(list, before, after));
    else if (selectedId !== null) select(selectionAfterEdit(list, before, after, selectedId));
    onWritten();
    return after;
  }

  const add = () => run(current => addItem(current, list), true);
  const duplicate = () => run(current => duplicateItem(current, selected, list), true);
  const remove = () => run(current => removeItem(current, selected, list));

  async function move(from: number, to: number) {
    const after = run(current => moveItem(current, from, to));
    if (!after) return;
    const at = Math.min(after.length - 1, Math.max(0, to));
    announcement = `${itemLabel(list, after[at], at)} moved to ${at + 1} of ${after.length}`;
    await focusRow(at);
  }

  async function focusRow(index: number) {
    await tick();
    rows?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.focus();
  }

  function startRename(index: number) {
    if (!items[index]) return;
    draft = itemLabel(list, items[index], index);
    renaming = index;
  }

  function commitRename() {
    if (renaming === null) return;
    const index = renaming, label = draft;
    renaming = null;
    if (label === itemLabel(list, items[index], index)) return;
    announcement = run(current => renameItem(current, index, label, list)) ? `Renamed to ${label}` : `Cannot rename to "${label}": it is blank or already used`;
  }

  function renameKey(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    const index = renaming;
    if (event.key === 'Enter') commitRename();
    else renaming = null;
    if (index !== null) void focusRow(index);
  }

  function rowKey(event: KeyboardEvent, index: number) {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (event.altKey && step) void move(index, index + step);
    else if (event.key === 'F2') startRename(index);
    else if (event.key === 'Escape' && selectedId !== null) select(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function drop(event: DragEvent, index: number) {
    if (dragFrom === null) return;
    event.preventDefault();
    event.stopPropagation();
    const from = dragFrom;
    endDrag();
    void move(from, index);
  }

  function dragOver(event: DragEvent, index: number) {
    if (dragFrom === null) return;
    event.preventDefault();
    dropAt = index;
  }

  function endDrag() {
    dragFrom = null;
    dropAt = null;
  }

  function isShown(item: ListItem): boolean {
    const field = list.showField ? findField(list, list.showField) : undefined;
    return !field || Boolean(item[field.key] ?? fieldDefault(list, field));
  }

  function focusAndSelect(input: HTMLInputElement) {
    input.focus();
    input.select();
  }
</script>

<section aria-label={list.label ?? list.id}>
  <h3>{list.label ?? list.id}</h3>
  {#if fixed.length}
    <ul>
      {#each fixed as entry (entry.id)}
        <li class:on={selectedId === `fixed:${entry.id}`}>
          <button class="name" aria-pressed={selectedId === `fixed:${entry.id}`} on:click={() => select(`fixed:${entry.id}`)}>{entry.label}</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if view.missing}
    <p>{list.node}.{list.prop} is not in this graph</p>
  {:else if !view.parsed.ok}
    <EditorListRepair {graph} {view} {recordHistory} {onWritten} />
  {:else}
    <ul bind:this={rows}>
      {#each items as item, index}
        {@const id = itemIdOf(list, item, index)}
        {@const label = itemLabel(list, item, index)}
        <li
          class:on={index === selected}
          class:drop={dropAt === index && dragFrom !== index}
          class:off={!isShown(item)}
          draggable={renaming !== index}
          on:dragstart={(event) => { dragFrom = index; event.dataTransfer?.setData('text/plain', label); }}
          on:dragover={(event) => dragOver(event, index)}
          on:drop={(event) => drop(event, index)}
          on:dragend={endDrag}
        >
          {#if list.showField}
            <input type="checkbox" aria-label="Show {label}" checked={isShown(item)}
              on:change={(event) => run(current => setItemShown(current, index, event.currentTarget.checked, list))} />
          {/if}
          {#if renaming === index}
            <input class="name" aria-label="Rename {label}" bind:value={draft} use:focusAndSelect on:keydown={renameKey} on:blur={commitRename} />
          {:else}
            <button class="name" data-index={index} aria-pressed={index === selected} title="Alt+Up or Alt+Down moves it, F2 renames it"
              on:click={() => select(id)} on:dblclick={() => startRename(index)} on:keydown={(event) => rowKey(event, index)}>{label}</button>
          {/if}
        </li>
      {/each}
    </ul>
    <div class="actions">
      <button disabled={full} on:click={add}>Add</button>
      <button disabled={selected < 0 || full} on:click={duplicate}>Duplicate</button>
      <button disabled={selected < 0} on:click={() => startRename(selected)}>Rename</button>
      <button disabled={selected < 0 || items.length <= (list.min ?? 0)} on:click={remove}>Delete</button>
    </div>
  {/if}
  <p class="status" aria-live="polite">{announcement}</p>
</section>

<style>
  h3 { margin: 12px 0 4px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 4px; border-top: 2px solid transparent; border-radius: 3px; }
  li.on { background: color-mix(in oklab, var(--editor-accent, var(--text-primary)) 18%, transparent); }
  li.off .name { opacity: 0.5; }
  li.drop { border-top-color: var(--editor-accent, var(--border-strong)); }
  .name { flex: 1; min-width: 0; padding: 3px 4px; overflow: hidden; text-align: left; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--text-primary); background: none; border: none; }
  input.name { background: var(--bg-panel); outline: 1px solid var(--border-strong); }
  .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .actions button { padding: 2px 8px; font-size: 10px; color: var(--text-tertiary); background: none; border: 1px solid var(--border-subtle); border-radius: 3px; cursor: pointer; }
  .actions button:hover:not(:disabled) { color: var(--text-primary); border-color: var(--editor-accent, var(--border-strong)); }
  .actions button:disabled { opacity: 0.4; cursor: default; }
  p { margin: 2px 0; font-size: 10px; color: var(--text-disabled); }
  .status:empty { display: none; }
</style>
