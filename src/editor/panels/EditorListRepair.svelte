<script lang="ts">
  /** Shown in place of a list whose text does not parse: the error, and the two
   *  ways out. The raw text stays in the graph until the user picks one. */
  import type { Graph } from '@/nodes/Graph';
  import { parseListValue } from '../lists/listItems';
  import { writeListText, type ListView } from '../lists/listSession';

  export let graph: Graph;
  export let view: ListView;
  export let recordHistory: () => void;
  export let onWritten: () => void;

  let draft: string | null = null;
  let draftError = '';

  function write(text: string) {
    writeListText(graph, view.list, text, recordHistory);
    draft = null;
    draftError = '';
    onWritten();
  }

  function apply() {
    const parsed = parseListValue(draft ?? '', view.list);
    if (parsed.ok) write(draft ?? '');
    else draftError = parsed.error;
  }
</script>

<div class="repair">
  <p role="alert">{draftError || (view.parsed.ok ? '' : view.parsed.error)}</p>
  {#if draft === null}
    <button on:click={() => { draft = view.text; }}>Fix</button>
  {:else}
    <textarea rows="6" spellcheck="false" aria-label="{view.list.label ?? view.list.id} JSON" bind:value={draft}></textarea>
    <button on:click={apply}>Apply</button>
    <button on:click={() => { draft = null; draftError = ''; }}>Cancel</button>
  {/if}
  <button on:click={() => write('[]')}>Reset to empty</button>
</div>

<style>
  .repair { padding: 4px 0; font-size: 10px; }
  p { margin: 0 0 4px; color: var(--text-primary); overflow-wrap: anywhere; }
  textarea { display: block; width: 100%; box-sizing: border-box; margin-bottom: 4px; font: 10px monospace; }
  button { font-size: 10px; cursor: pointer; }
</style>
