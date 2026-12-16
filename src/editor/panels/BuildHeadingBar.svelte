<script lang="ts">
  /**
   * "Build panel": the strip beside a group or subgroup heading. The handle drags the heading (onto
   * another heading to reorder, onto a tab to move it there); the switch slot takes a dropped
   * parameter as the folder's on/off switch. The menu does the same from the keyboard.
   */
  import type { EditorDeclaration, PublishedParameter } from '../../../packages/contracts/src/index.js';
  import { folderFor } from '../../../packages/contracts/src/index.js';
  import { setFolderToggle, setHeadingTab, splitKey, stepHeading, type BuildDrag, type BuildTarget } from '../panelBuilder';

  export let key: string;
  export let editor: EditorDeclaration;
  export let tabs: readonly string[];
  export let apply: (edit: (editor: EditorDeclaration) => EditorDeclaration) => void;
  export let start: (drag: BuildDrag, event: DragEvent) => void;
  export let end: () => void;
  export let over: (target: BuildTarget, event: DragEvent) => void;
  export let drop: (target: BuildTarget, event: DragEvent) => void;

  $: folder = folderFor(editor, key);
  $: place = splitKey(key);
  /** The parameters under the heading: the switch choices. */
  $: under = (editor.parameters ?? []).filter((item: PublishedParameter) => item.group === place.group && (!place.subgroup || item.subgroup === place.subgroup));
  $: switchName = (editor.parameters ?? []).find(item => item.id === folder?.toggle);
  let open = false;

  function onKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(next => stepHeading(next, key, event.key === 'ArrowUp' ? -1 : 1));
  }
</script>

<div class="bar">
  <button class="handle" draggable="true" aria-label="Move {key}" title="Drag onto another heading or a tab; or press ↑ ↓"
    on:dragstart={(event) => start({ kind: 'heading', key }, event)} on:dragend={end} on:keydown={onKey}>⠿</button>
  <span class="slot" role="group" aria-label="Switch of {key}" title="Drop a parameter here to make it this heading's on/off switch"
    on:dragover={(event) => over({ kind: 'switch', key }, event)} on:drop={(event) => drop({ kind: 'switch', key }, event)}>
    switch: {switchName ? (switchName.label ?? switchName.id) : 'none'}</span>
  {#if folder?.tab}<span>tab: {folder.tab}</span>{/if}
  <button class="more" aria-expanded={open} aria-label="Arrange {key}" on:click={() => { open = !open; }}>⋯</button>
</div>
{#if open}
  <div class="menu" role="group" aria-label="Arrange {key}">
    <div class="line">
      <button on:click={() => apply(next => stepHeading(next, key, -1))}>Move up</button>
      <button on:click={() => apply(next => stepHeading(next, key, 1))}>Move down</button>
    </div>
    <label class="line">Tab
      <select aria-label="Tab of {key}" value={folder?.tab ?? ''} on:change={(event) => apply(next => setHeadingTab(next, key, event.currentTarget.value || undefined))}>
        <option value="">None</option>
        {#each tabs as tab (tab)}<option value={tab}>{tab}</option>{/each}
      </select>
    </label>
    <label class="line">Switch
      <select aria-label="Switch of {key}" value={folder?.toggle ?? ''} on:change={(event) => apply(next => setFolderToggle(next, key, event.currentTarget.value || undefined))}>
        <option value="">None</option>
        {#each under as item (item.id)}<option value={item.id}>{item.label ?? item.id}</option>{/each}
      </select>
    </label>
  </div>
{/if}

<style>
  .bar { display: flex; align-items: center; gap: 6px; font-size: 10px; color: var(--text-muted); }
  .handle { padding: 0 4px; background: none; border: 1px solid var(--border-subtle); border-radius: 3px; color: var(--text-tertiary); cursor: grab; }
  .slot { flex: 1; padding: 0 6px; border: 1px dashed var(--border-subtle); border-radius: 3px; }
  .more { background: none; border: none; color: var(--text-tertiary); cursor: pointer; }
  .menu { display: grid; gap: 4px; margin: 2px 0 6px; padding: 6px; border: 1px solid var(--border-faint); border-radius: 3px; font-size: 10px; }
  .line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .menu select, .menu button { font-size: 10px; }
</style>
