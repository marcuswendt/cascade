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
  import type {
    EditorDeclaration, EditorPreset, EditorStorageAdapter, EditorVersionInfo, PublishedParameter,
  } from '../../../packages/contracts/src/index.js';
  import ParameterRow from '../ParameterRow.svelte';
  import { sharedContextStore } from '../dockview/renderer';
  import { setStudioParameter } from '../StudioParameterController';
  import {
    editorActive, editorSelection, eventShortcutKey, findShortcut, groupsForObject, presetChanges, publishedChoices, publishedParameterGroups,
    publishedRange, publishedRows, publishedValues, shortcutChanges, themeStyle, visibleGroups,
  } from '../editorMode';
  import { editorSceneHost, editorStorageFor } from '../editorStorage';
  import { graphReader } from '../lists/listItems';
  import { applyListChoice, presetListChanges, presetListsNeedingChoice } from '../lists/listPresets';
  import { writableChanges } from '../lists/listSession';
  import { fieldShortcutChange } from '../lists/listShortcut';
  import { editorSelection as listSelection } from '../stores/editorSelection';
  import EditorLists from './EditorLists.svelte';
  import EditorParamsExchange from './EditorParamsExchange.svelte';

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
      syncValues();
    }, 400);
    const release = () => { recorded = false; };
    window.addEventListener('mouseup', release);
    window.addEventListener('keydown', onKey);
    return () => { clearInterval(timer); window.removeEventListener('mouseup', release); window.removeEventListener('keydown', onKey); };
  });

  $: editor = graph?.editor as EditorDeclaration | undefined;
  $: objects = editor?.objects ?? [];
  $: picked = objects.find(object => object.id === $editorSelection);
  /** Published values by id for `visibleWhen`: re-read on every write and on the
   *  tick (an undo), and swapped only when they differ, so rows are not redrawn mid-scrub. */
  let values: Record<string, unknown> = {};
  let valuesKey = '';
  function syncValues() {
    const next = publishedValues(graph, editor), key = JSON.stringify(next);
    if (key !== valuesKey) { valuesKey = key; values = next; }
  }
  $: if (editor && version >= 0) syncValues();
  $: groups = version >= 0 ? publishedRows(graph, visibleGroups(groupsForObject(publishedParameterGroups(editor), picked), values)) : [];
  $: presets = (editor?.presets ?? []) as readonly EditorPreset[];
  $: storage = editor ? editorStorageFor(editor.storage, editor.id) : null;
  $: if (storage) refreshVersions(storage);

  /** `editor.shortcuts`, outside text fields only, so typing a value never fires one. */
  function onKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (!graph || target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const shortcut = findShortcut(editor, eventShortcutKey(event));
    if (!shortcut) return;
    event.preventDefault();
    const preset = presets.find(candidate => candidate.id === shortcut.preset);
    if (preset) return applyPreset(preset);
    const change = fieldShortcutChange(editor, shortcut, $listSelection, graph);
    applyChanges(change ? [change] : shortcutChanges(graph, editor, shortcut));
  }

  let versions: EditorVersionInfo[] = [];
  let versionError = '';
  async function refreshVersions(adapter: EditorStorageAdapter) {
    try { versions = await adapter.list(); versionError = ''; } catch (error) { versionError = (error as Error).message; }
  }
  let current: string | undefined = $editorActive.version;
  $: editorActive.update(active => (active.version === current ? active : { ...active, version: current }));
  async function versionAction(run: (adapter: EditorStorageAdapter) => Promise<unknown>) {
    if (!storage) return;
    try { await run(storage); } catch (error) { versionError = (error as Error).message; }
    await refreshVersions(storage);
  }
  const host = () => { const h = editorSceneHost(); if (!h) throw new Error('Versions need Studio'); return h; };
  const saveVersion = () => versionAction(async adapter => {
    current = (await adapter.save(await host().scene(), { parent: current })).id;
  });
  const openVersion = (id: string) => versionAction(async adapter => {
    const version = await adapter.load(id);
    if (version) { await host().apply(version.scene); current = id; }
  });
  const forkVersion = (id: string) => versionAction(async adapter => { current = (await adapter.fork(id)).id; });
  const labelVersion = (version: EditorVersionInfo) => versionAction(async adapter => {
    const label = prompt('Label', version.label ?? '');
    if (label !== null) await adapter.label(version.id, label.trim() || null);
  });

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
    syncValues();
  }

  /** A preset waiting for Keep or Replace, because lists it does not set hold items. */
  let asking: { preset: EditorPreset; names: string } | null = null;
  function applyPreset(preset: EditorPreset, choice?: 'keep' | 'replace') {
    const lists = graph ? presetListsNeedingChoice(graph.editor, preset, graphReader(graph)) : [];
    asking = lists.length && !choice ? { preset, names: lists.map(list => list.label ?? list.id).join(', ') } : null;
    if (asking) return;
    if (graph) {
      const listChanges = [...presetListChanges(graph.editor, preset), ...applyListChoice(lists, choice ?? 'keep')];
      applyChanges([...presetChanges(graph, graph.editor, preset), ...writableChanges(graph, listChanges).writes]);
    }
    editorActive.update(active => ({ ...active, preset: preset.id }));
  }

  function applyChanges(changes: { node: string; prop: string; value: unknown }[]) {
    if (!graph || changes.length === 0) return;
    recordHistory?.();
    for (const change of changes) setStudioParameter(graph.getNode(change.node), change.prop, change.value);
    recorded = false;
    version += 1;
    syncValues();
  }
</script>

<div class="editor-panel" style={themeStyle(editor?.theme)}>
  {#if editor?.help}<p class="about">{editor.help}</p>{/if}
  {#if objects.length}
    <div class="strip" aria-label="Objects">
      {#each objects as object (object.id)}
        <button class="chip" class:on={object.id === $editorSelection} title={object.help ?? ''}
          on:click={() => editorSelection.set(object.id === $editorSelection ? null : object.id)}>{object.label ?? object.id}</button>
      {/each}
    </div>
  {/if}
  <div class="strip">
    {#each presets as preset (preset.id)}
      <button class="chip" class:on={preset.id === $editorActive.preset} on:click={() => applyPreset(preset)}>{preset.label}</button>
    {/each}
    <span class="spacer"></span>
    <button class="chip" title="Open a scene file" on:click={() => onAction?.('openScene')}>Open scene</button>
    <button class="chip" title="Save the published values as a scene" on:click={() => onAction?.('saveScene')}>Save scene</button>
  </div>
  {#if asking}
    {@const { preset, names } = asking}
    <div class="strip" role="group" aria-label="Apply {preset.label}">
      <span class="help">{preset.label} does not set {names}. Keep the items, or replace them with an empty list?</span>
      <button class="chip" on:click={() => applyPreset(preset, 'keep')}>Keep</button>
      <button class="chip" on:click={() => applyPreset(preset, 'replace')}>Replace</button>
      <button class="chip" on:click={() => { asking = null; }}>Cancel</button>
    </div>
  {/if}
  {#if graph && editor?.lists?.length}<EditorLists {graph} {editor} {version} {recordHistory} />{/if}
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
              choices={publishedChoices(row.published)}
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
  {#if storage}
    <section>
      <h3>Versions <button class="chip" on:click={saveVersion}>Save version</button></h3>
      {#if versionError}<p class="missing">{versionError}</p>{/if}
      {#each versions as version (version.id)}
        <div class="version" class:on={version.id === current}>
          <button class="link" on:click={() => openVersion(version.id)}>{version.label ?? new Date(version.savedAt).toLocaleString()}</button>
          <span class="help">{version.line}</span>
          <button class="chip" on:click={() => labelVersion(version)}>Label</button>
          <button class="chip" on:click={() => forkVersion(version.id)}>Fork</button>
        </div>
      {/each}
    </section>
  {/if}
  {#if graph && (editor?.parameters?.length || editor?.lists?.length)}<EditorParamsExchange {graph} {editor} {applyChanges} />{/if}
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

  .chip:hover,
  .chip.on {
    color: var(--text-primary);
    border-color: var(--editor-accent, var(--border-strong));
  }

  .about {
    margin: 0 0 8px;
    font-size: 11px;
    white-space: pre-line;
  }

  .version {
    display: flex;
    gap: 4px;
    align-items: baseline;
  }

  .version.on .link {
    color: var(--editor-accent, var(--text-primary));
  }

  .link {
    flex: 1;
    text-align: left;
    background: none;
    border: none;
    padding: 2px 0;
    color: inherit;
    cursor: pointer;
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
