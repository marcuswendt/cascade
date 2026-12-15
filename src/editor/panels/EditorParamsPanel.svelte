<script lang="ts">
  /**
   * Editor mode's parameter panel: the graph's published parameters
   * (`editor.parameters`), grouped and ordered by editorMode.ts, each drawn
   * by the Inspector's own row and bound to its (node, prop). Writes go through
   * setStudioParameter with the shared history, so undo is Studio's undo.
   * Above them, the presets the graph declares and the scene open/save.
   */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { EditorPreset, PublishedParameter } from '../../../packages/contracts/src/index.js';
  import ParameterRow from '../ParameterRow.svelte';
  import { sharedContextStore } from '../dockview/renderer';
  import { setStudioParameter } from '../StudioParameterController';
  import { presetChanges, publishedParameterGroups, publishedRange, publishedRows } from '../editorMode';

  export let panelId: string;
  export let panelApi: any = undefined;
  void panelId;
  void panelApi;

  $: graph = ($sharedContextStore?.graph ?? undefined) as Graph | undefined;
  $: recordHistory = $sharedContextStore?.onRecordHistory;
  $: onAction = $sharedContextStore?.onAction;

  /** `graph.editor` and the node objects change outside anything Svelte sees
   *  (a publish in the Inspector, an undo rebuilding nodes), so a cheap tick
   *  re-reads them only when their fingerprint moved. */
  let version = 0;
  let fingerprint = '';
  onMount(() => {
    const timer = setInterval(() => {
      const next = `${JSON.stringify(graph?.editor?.parameters ?? [])}|${graph?.nodes.length ?? 0}|${graph?.nodes.map(n => n.id).join(',') ?? ''}`;
      if (next !== fingerprint) { fingerprint = next; version += 1; }
    }, 400);
    const release = () => { recorded = false; };
    window.addEventListener('mouseup', release);
    return () => { clearInterval(timer); window.removeEventListener('mouseup', release); };
  });

  $: groups = version >= 0 ? publishedRows(graph, publishedParameterGroups(graph?.editor)) : [];
  $: presets = (graph?.editor?.presets ?? []) as readonly EditorPreset[];

  /** One history entry per gesture, as in the Inspector: a scrub is one undo. */
  let recorded = false;
  function recordOnce() {
    if (recorded) return;
    recordHistory?.();
    recorded = true;
  }

  function write(published: PublishedParameter, value: unknown) {
    const node = graph?.getNode(published.node);
    setStudioParameter(node, published.prop, value, recordOnce);
  }

  function applyPreset(preset: EditorPreset) {
    if (!graph) return;
    const changes = presetChanges(graph, graph.editor, preset);
    if (changes.length === 0) return;
    recordHistory?.();
    for (const change of changes) setStudioParameter(graph.getNode(change.node), change.prop, change.value);
    recorded = false;
    version += 1;
  }
</script>

<div class="editor-panel">
  <div class="strip">
    {#each presets as preset (preset.id)}
      <button class="chip" on:click={() => applyPreset(preset)}>{preset.label}</button>
    {/each}
    <span class="spacer"></span>
    <button class="chip" title="Open a scene file" on:click={() => onAction?.('openScene')}>Open scene</button>
    <button class="chip" title="Save the published values as a scene" on:click={() => onAction?.('saveScene')}>Save scene</button>
  </div>
  {#if groups.length === 0}
    <p class="empty">No published parameters. Share a parameter from the Inspector in Studio to show it here.</p>
  {/if}
  {#each groups as group (group.name)}
    <section>
      {#if group.name}<h3>{group.name}</h3>{/if}
      {#each group.rows as row (row.published.id)}
        {#if row.node && row.parameter}
          {#key `${version}:${row.published.id}`}
            <ParameterRow
              node={row.node}
              parameter={row.parameter}
              label={row.published.label}
              range={publishedRange(row.published, row.parameter.options ?? {})}
              onChange={(value) => write(row.published, value)}
              onRecordHistory={recordOnce}
            />
          {/key}
          {#if row.published.help}<p class="help">{row.published.help}</p>{/if}
        {:else}
          <p class="missing">{row.published.label ?? row.published.id}: {row.published.node}.{row.published.prop} {graph?.getNode(row.published.node)?.parameters.length === 0
            ? 'is unavailable: its node did not load (the Log in Studio says why)'
            : 'is not in this graph'}</p>
        {/if}
      {/each}
    </section>
  {/each}
</div>

<style>
  .editor-panel {
    height: 100%;
    overflow-y: auto;
    padding: 8px 12px 16px;
    box-sizing: border-box;
    background: var(--bg-panel);
    color: var(--text-secondary);
  }

  .strip {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border-faint);
    margin-bottom: 4px;
  }

  .spacer {
    flex: 1;
  }

  .chip {
    font-size: 10px;
    padding: 2px 8px;
    background: none;
    border: 1px solid var(--border-subtle);
    border-radius: 3px;
    color: var(--text-tertiary);
    cursor: pointer;
  }

  .chip:hover {
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  h3 {
    margin: 12px 0 2px;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }

  .help,
  .empty,
  .missing {
    margin: 2px 0 6px;
    font-size: 10px;
    color: var(--text-disabled);
  }
</style>
