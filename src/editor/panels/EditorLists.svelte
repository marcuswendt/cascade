<script lang="ts">
  /** The lists the graph's editor declares (`editor.lists`), read from the live
   *  props. An undo or an agent's edit happens outside anything Svelte sees, so
   *  a cheap tick re-reads them, as the panel does for published values. */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { EditorDeclaration } from '../../../packages/contracts/src/index.js';
  import { publishedValues } from '../publishedRows';
  import { readList, type ListView } from '../lists/listSession';
  import { editorSelection } from '../stores/editorSelection';
  import EditorListItemPane from './EditorListItemPane.svelte';
  import EditorListOutliner from './EditorListOutliner.svelte';

  export let graph: Graph;
  export let editor: EditorDeclaration;
  /** The panel's own write counter: a preset or shortcut may have set a list. */
  export let version = 0;
  export let recordHistory: () => void = () => {};

  let views: ListView[] = [];
  let seen = '';
  function refresh() {
    const next = (editor.lists ?? []).map(list => readList(graph, list));
    const key = JSON.stringify([next.map(view => [view.missing, view.text]), publishedValues(graph, editor)]);
    if (key !== seen) { seen = key; views = next; }
  }
  $: if (graph && editor && version >= 0) { seen = ''; refresh(); }

  onMount(() => {
    const timer = setInterval(refresh, 400);
    return () => clearInterval(timer);
  });
</script>

{#each views as view (view.list.id)}
  <EditorListOutliner {graph} {view} {recordHistory} onWritten={refresh} />
  {#if $editorSelection?.nodeId === view.list.node && $editorSelection.prop === view.list.prop}
    <EditorListItemPane {graph} {editor} {view} itemId={$editorSelection.itemId} {recordHistory} onWritten={refresh} />
  {/if}
{/each}
