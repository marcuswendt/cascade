<script lang="ts">
  /** Copy every published value and list as JSON, and apply JSON pasted back:
   *  all of it as one undo step, or none of it. */
  import type { Graph } from '@/nodes/Graph';
  import type { EditorDeclaration } from '../../../packages/contracts/src/index.js';
  import { applyParametersJson, copyParametersJson } from '../lists/listExchange';
  import { graphReader, type PropChange } from '../lists/listItems';
  import { writableChanges } from '../lists/listSession';

  export let graph: Graph;
  export let editor: EditorDeclaration;
  /** Writes the changes as one undo step. */
  export let applyChanges: (changes: PropChange[]) => void;

  /** The copied text, shown only when the clipboard refused it. */
  let copied = '';
  let draft = '';
  let error = '';
  let status = '';
  let warnings: string[] = [];

  async function copy() {
    const text = copyParametersJson(editor, graphReader(graph));
    copied = '';
    try {
      await navigator.clipboard.writeText(text);
      status = 'Copied';
    } catch {
      copied = text;
      status = 'The clipboard is not available: copy the text below';
    }
  }

  function apply() {
    error = status = '';
    warnings = [];
    const result = applyParametersJson(editor, draft, graphReader(graph));
    if (!result.ok) { error = result.error; return; }
    const { writes, missing } = writableChanges(graph, result.changes);
    applyChanges(writes);
    warnings = [...result.warnings, ...missing.map(change => `${change.node}.${change.prop} is not in this graph: skipped`)];
    status = `Applied ${writes.length} ${writes.length === 1 ? 'value' : 'values'}`;
  }
</script>

<section aria-label="Parameters as JSON">
  <button on:click={copy}>Copy parameters</button>
  {#if copied}<textarea readonly rows="6" aria-label="Copied parameters" value={copied} on:focus={(event) => event.currentTarget.select()}></textarea>{/if}
  <textarea rows="3" spellcheck="false" aria-label="Parameters JSON" placeholder="Paste parameters JSON" bind:value={draft}></textarea>
  <button disabled={!draft.trim()} on:click={apply}>Apply JSON</button>
  {#if error}<p role="alert">{error}</p>{/if}
  {#each warnings as warning}<p>{warning}</p>{/each}
  <p aria-live="polite">{status}</p>
</section>

<style>
  section { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--border-faint); }
  button { padding: 2px 8px; font-size: 10px; color: var(--text-tertiary); background: none; border: 1px solid var(--border-subtle); border-radius: 3px; cursor: pointer; }
  button:hover:not(:disabled) { color: var(--text-primary); border-color: var(--border-strong); }
  button:disabled { opacity: 0.4; cursor: default; }
  textarea { display: block; width: 100%; box-sizing: border-box; margin: 4px 0; font: 10px monospace; }
  p { margin: 2px 0; font-size: 10px; color: var(--text-tertiary); }
  p[role='alert'] { color: var(--text-primary); }
</style>
