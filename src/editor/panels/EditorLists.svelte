<script lang="ts">
  /** The lists the graph's editor declares (`editor.lists`), read from the live
   *  props. An undo or an agent's edit happens outside anything Svelte sees, so
   *  a cheap tick re-reads them, as the panel does for published values. */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { EditorDeclaration } from '../../../packages/contracts/src/index.js';
  import { publishedValues, visibleEntries } from '../publishedRows';
  import { liveEffectiveValues } from '../inheritedRows';
  import { itemIndex, readList, type ListView } from '../lists/listSession';
  import { editorSelection } from '../stores/editorSelection';
  import EditorListItemPane from './EditorListItemPane.svelte';
  import EditorListOutliner from './EditorListOutliner.svelte';

  export let graph: Graph;
  export let editor: EditorDeclaration;
  /** The panel's own write counter: a preset or shortcut may have set a list. */
  export let version = 0;
  export let recordHistory: () => void = () => {};
  /** Draws the Scene entry above the first list; off where the objects strip has one. */
  export let sceneEntry = true;

  let views: ListView[] = [];
  let seen = '';
  /** Effective published values, which a fixed entry's `visibleWhen` reads. */
  let values: Record<string, unknown> = {};
  function refresh() {
    const next = (editor.lists ?? []).map(list => readList(graph, list));
    const own = publishedValues(graph, editor);
    const key = JSON.stringify([next.map(view => [view.missing, view.text]), own]);
    if (key !== seen) { seen = key; views = next; values = liveEffectiveValues(graph, editor, own); }
  }
  $: if (graph && editor && version >= 0) { seen = ''; refresh(); }

  /** An entry that went (hidden by its rule, deleted, undone) gives the panel back to the scene. Text that does not
   *  parse keeps its selection: the item is there again once it is repaired. */
  $: at = $editorSelection;
  $: picked = at && views.find(({ list }) => list.node === at.nodeId && list.prop === at.prop);
  $: {
    const view = picked;
    if (at && view && (view.missing || view.parsed.ok)
      && !visibleEntries(view.list.fixed, values).some(entry => `fixed:${entry.id}` === at.itemId)
      && itemIndex(view.list, view.parsed.ok ? view.parsed.items : [], at.itemId) < 0) editorSelection.set(null);
  }

  onMount(() => {
    const timer = setInterval(refresh, 400);
    return () => clearInterval(timer);
  });
</script>

{#if sceneEntry}
  <button class="scene" class:on={!picked} aria-pressed={!picked} on:click={() => editorSelection.set(null)}>Scene</button>
{/if}
{#each views as view (view.list.id)}
  <EditorListOutliner {graph} {view} fixed={visibleEntries(view.list.fixed, values)} {recordHistory} onWritten={refresh} />
  {#if at && picked === view}
    <EditorListItemPane {graph} {editor} {view} itemId={at.itemId} {recordHistory} onWritten={refresh} />
  {/if}
{/each}

<style>
  .scene { width: 100%; margin-top: 4px; padding: 3px 4px; text-align: left; font-size: 11px; color: var(--text-primary); background: none; border: none; border-radius: 3px; cursor: pointer; }
  .scene.on { background: color-mix(in oklab, var(--editor-accent, var(--text-primary)) 18%, transparent); }
</style>
