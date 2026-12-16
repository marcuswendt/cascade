<script lang="ts">
  /**
   * Editor mode's parameter panel: the graph's published parameters
   * (`editor.parameters`), grouped and ordered by publishedRows.ts, each drawn
   * by the Inspector's own row and bound to its (node, prop). Writes go through
   * setStudioParameter with the shared history, so undo is Studio's undo.
   * Above them, the presets the graph declares and the scene open/save.
   * "Build panel" arranges the rows by dragging (panelBuilder.ts): each drop rewrites the
   * document's `editor` section as one undo step, and the panel itself is the preview.
   */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type {
    EditorDeclaration, EditorPreset, EditorStorageAdapter, EditorVersionInfo, PublishedParameter,
  } from '../../../packages/contracts/src/index.js';
  import {
    buttonChanges, editorProjectPanel, editorTabs, folderFor, headingState, presetForChoice, rowDisabled, switchOff, switchOnValue,
  } from '../../../packages/contracts/src/index.js';
  import { idChanges, linkWrites, withButtonRows, withoutButtonRows } from '../editorButtons';
  import { loadedValues } from '../loadedValues';
  import { frozenStudio } from '../frozenStudio';
  import { addTab, dropEdit, headingKeys, type BuildDrag, type BuildTarget } from '../panelBuilder';
  import BuildHeadingBar from './BuildHeadingBar.svelte';
  import BuildParamBar from './BuildParamBar.svelte';
  import { sharedContextStore } from '../dockview/renderer';
  import { setStudioParameter } from '../StudioParameterController';
  import { editorActive, editorSelection, galleryPick } from '../editorMode';
  import {
    eventShortcutKey, findShortcut, groupsForObject, groupsForTab, visibleEntries, presetChanges, publishedParameterGroups,
    publishedRows, publishedValues, sharesLine, shortcutChanges, tabsWithRows, themeStyle, visibleGroups, withoutSwitchRows,
    type PublishedRow,
  } from '../publishedRows';
  import { panelEntries, readGroupState, writeGroupState, type GroupState, type PanelEntry } from '../editorGroups';
  import { inheritedRows, liveEffectiveValues, type RowInheritance } from '../inheritedRows';
  import { editorSceneHost, editorStorageFor } from '../editorStorage';
  import { graphReader } from '../lists/listItems';
  import { applyListChoice, presetListChanges, presetListsNeedingChoice } from '../lists/listPresets';
  import { writableChanges } from '../lists/listSession';
  import { fieldShortcutChange } from '../lists/listShortcut';
  import { editorSelection as listSelection } from '../stores/editorSelection';
  import EditorGroupHeading from './EditorGroupHeading.svelte';
  import EditorLists from './EditorLists.svelte';
  import EditorParamsExchange from './EditorParamsExchange.svelte';
  import EditorPublishedRow from './EditorPublishedRow.svelte';
  import EditorVectorRow from './EditorVectorRow.svelte';
  import EditorVersionRows from './EditorVersionRows.svelte';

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
      const layout = graph?.editor;
      const next = `${JSON.stringify([layout?.parameters ?? [], layout?.groups, layout?.tabs, layout?.folders, layout?.buttons, layout?.links])}|${graph?.nodes.length ?? 0}|${graph?.nodes.map(n => n.id).join(',') ?? ''}`;
      if (next !== fingerprint) { fingerprint = next; version += 1; }
      syncValues();
    }, 400);
    const release = () => { recorded = false; };
    window.addEventListener('mouseup', release);
    // Keyboard edits have no mouseup: leaving a field, or a pick in a dropdown, ends the gesture.
    const chosen = (event: Event) => { if ((event.target as HTMLElement).matches('select, input[type="checkbox"]')) release(); };
    window.addEventListener('focusout', release);
    window.addEventListener('change', chosen);
    window.addEventListener('keydown', onKey);
    return () => { clearInterval(timer); window.removeEventListener('mouseup', release); window.removeEventListener('focusout', release); window.removeEventListener('change', chosen); window.removeEventListener('keydown', onKey); };
  });

  $: editor = (version >= 0 ? graph?.editor : undefined) as EditorDeclaration | undefined;
  $: objects = visibleEntries(editor?.objects, values);
  $: picked = objects.find(object => object.id === $editorSelection);
  /** Effective published values by id for `visibleWhen`, and the `inherits` rows: re-read on every write and on the
   *  tick (an undo), and swapped only when they differ, so rows are not redrawn mid-scrub. */
  let values: Record<string, unknown> = {};
  let inherited: Record<string, RowInheritance> = {};
  let valuesKey = '';
  function syncValues() {
    const own = publishedValues(graph, editor), rows = inheritedRows(graph, editor, own), key = JSON.stringify([own, rows]);
    if (key !== valuesKey) { valuesKey = key; inherited = rows; values = liveEffectiveValues(graph, editor, own); }
  }
  $: if (editor && version >= 0) syncValues();
  /** An entry of `editor.lists` is picked: its rows stand in for the scene's groups. */
  $: listPicked = (editor?.lists ?? []).some(list => list.node === $listSelection?.nodeId && list.prop === $listSelection.prop);
  // One thing is picked at a time, and an object that its rule hides hands back to the scene.
  $: if (valuesKey && $editorSelection !== null && (listPicked || (editor?.objects && !picked))) editorSelection.set(null);
  function pick(object: string | null) {
    listSelection.set(null);
    editorSelection.set(object);
  }
  /** A project panel Studio can show stands in for the generated rows (`placement: "replace"`). */
  $: replaced = editor?.panel?.placement === 'replace' && editorProjectPanel(editor.panel) !== undefined;
  /** `editor.buttons` stand in as rows without a node, so groups, tabs and the Build panel place them as any row. */
  $: layout = withButtonRows(editor);
  $: buttonIds = new Set((editor?.buttons ?? []).map(button => button.id));
  $: narrowed = groupsForObject(publishedParameterGroups(layout), picked);
  /** `editor.tabs`: the bar lists the tabs holding rows (a picked object's), before `visibleWhen`, so it does not jump. */
  $: tabs = building ? editorTabs(layout) : tabsWithRows(narrowed, layout);
  let tab: string | undefined;
  $: shownTab = tab !== undefined && tabs.includes(tab) ? tab : tabs[0];
  $: tabGroups = groupsForTab(narrowed, layout, shownTab);
  /** Building draws every row, those hidden right now and bool switches too, so each can be arranged. */
  $: groups = version >= 0 && !replaced && !listPicked
    ? publishedRows(graph, building ? tabGroups : withoutSwitchRows(visibleGroups(tabGroups, values), editor, values)) : [];

  /** "Build panel": off by default, and never in a frozen export, which cannot save. */
  let building = false;
  const canBuild = frozenStudio() === null;
  $: shownIds = new Set(visibleGroups(tabGroups, values).flatMap(group => group.parameters.map(parameter => parameter.id)));
  $: headings = headingKeys(layout);
  let dragged: BuildDrag | null = null;
  let hovered = '';
  let newTab = '';
  const targetKey = (target: BuildTarget) => JSON.stringify(target);
  /** One edit of the `editor` section, as Studio's other document edits: one history entry, then the new section.
   *  The edit sees the buttons as rows; they go back into `buttons` after it. */
  function arrange(edit: (editor: EditorDeclaration) => EditorDeclaration) {
    const before = graph?.editor, view = withButtonRows(before);
    if (!graph || !before || !view) return;
    const next = edit(view);
    if (next === view) return;
    recordHistory?.();
    graph.editor = withoutButtonRows(next, new Set((before.buttons ?? []).map(button => button.id)));
    graph.elements = [...graph.elements];
    recorded = false;
    version += 1;
  }
  function start(drag: BuildDrag, event: DragEvent) {
    dragged = drag;
    if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', drag.kind === 'param' ? drag.id : drag.key); }
  }
  function end() { dragged = null; hovered = ''; }
  /** A target takes the drag only when dropping there changes something; otherwise the slot around it may. */
  function over(target: BuildTarget, event: DragEvent) {
    if (!building || !dragged || !layout || dropEdit(layout, dragged, target) === layout) return;
    event.preventDefault();
    event.stopPropagation();
    hovered = targetKey(target);
  }
  function drop(target: BuildTarget, event: DragEvent) {
    const drag = dragged;
    if (!building || !drag || !layout || dropEdit(layout, drag, target) === layout) return;
    event.preventDefault();
    event.stopPropagation();
    end();
    arrange(next => dropEdit(next, drag, target));
  }
  const slotOf = (entry: PanelEntry<PublishedRow<any, any>>): BuildTarget => (entry.kind === 'heading' ? { kind: 'heading', key: entry.key }
    : { kind: 'row', id: (entry.kind === 'line' ? entry.rows[0]! : entry.row).published.id });
  /** A line of `row` parameters: null when they cannot share one (fall back to rows), else whether it is greyed out. */
  function lineOff(rows: readonly PublishedRow<any, any>[], within: readonly string[]): boolean | null {
    const off = rows.map(row => rowDisabled(editor, row.published, within, values));
    return sharesLine(rows) && off.every(value => value === off[0]) ? off[0]! : null;
  }
  /** What each folder switch held before it was turned off, so turning it on restores it. */
  const beforeOff: Record<string, unknown> = {};
  /** A folder's header switch writes its parameter, as its own undo step. */
  function flip(key: string, on: boolean) {
    const folder = folderFor(editor, key), published = editor?.parameters?.find(parameter => parameter.id === folder?.toggle);
    if (!folder || !published) return;
    const current = values[published.id];
    if (!on) beforeOff[key] = current;
    const next = on ? switchOnValue(folder, current, beforeOff[key]) : switchOff(folder, current);
    revert(published, typeof next === 'number' && published.max !== undefined ? Math.min(next, published.max) : next);
  }
  let groupState: GroupState = {};
  $: editorId = editor?.id ?? '';
  $: groupState = readGroupState(editorId);
  function toggleGroup(key: string, open: boolean) {
    groupState = { ...groupState, [key]: open };
    writeGroupState(editorId, groupState);
  }
  $: presets = (editor?.presets ?? []) as readonly EditorPreset[];
  // A tap in the Gallery: the same path as a chip, so lists, links and the undo step behave alike.
  $: if ($galleryPick && graph && presets.length) {
    const picked = presets.find(preset => preset.id === $galleryPick);
    galleryPick.set(null);
    if (picked) applyPreset(picked);
  }
  $: storage = editor ? editorStorageFor(editor.storage, editor.id) : null;
  $: if (storage) refreshVersions(storage);

  /** `editor.shortcuts`, outside text fields only, so typing a value never fires one. */
  function onKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    const shortcut = !graph || target?.closest('input, textarea, select, [contenteditable="true"]') ? undefined : findShortcut(editor, eventShortcutKey(event));
    if (!graph || !shortcut) return leave(event, target);
    event.preventDefault();
    const preset = presets.find(candidate => candidate.id === shortcut.preset);
    if (preset) return applyPreset(preset);
    const change = fieldShortcutChange(editor, shortcut, $listSelection, graph);
    const changes = change ? [change] : shortcutChanges(graph, editor, shortcut);
    const stands = changes.length === 1 && presetForChoice(editor, changes[0]!);
    if (stands) applyPreset(stands);
    else applyChanges(changes);
  }

  let panel: HTMLElement;
  /** Esc in the panel goes back to the scene; while typing it stays the field's own. */
  function leave(event: KeyboardEvent, target: HTMLElement | null) {
    if (event.key !== 'Escape' || event.defaultPrevented || !panel?.contains(target)) return;
    if (target?.closest('textarea, select, input:not([type="range"], [type="checkbox"]), [contenteditable="true"]')) return;
    if (!listPicked && $editorSelection === null) return;
    event.preventDefault();
    pick(null);
  }

  let versions: EditorVersionInfo[] = [];
  let versionError = '';
  async function refreshVersions(adapter: EditorStorageAdapter) {
    try { versions = await adapter.list(); versionError = ''; } catch (error) { versionError = (error as Error).message; }
  }
  let current: string | undefined = $editorActive.version;
  $: editorActive.update(active => (active.version === current ? active : { ...active, version: current }));
  async function versionAction(run: (adapter: EditorStorageAdapter) => Promise<unknown>) {
    if (!storage) return false;
    let failure = '';
    try { await run(storage); } catch (error) { failure = (error as Error).message; }
    await refreshVersions(storage);
    if (failure) versionError = failure;
    return !failure;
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
  /** The next save continues from the deleted version's parent, as its children do. */
  const versionRemoved = (version: EditorVersionInfo) => { if (current === version.id) current = version.parent; };

  /** One history entry per gesture, as in the Inspector: a scrub is one undo. */
  let recorded = false;
  function recordOnce() {
    if (recorded) return;
    recordHistory?.();
    recorded = true;
  }

  function write(published: PublishedParameter, value: unknown) {
    const preset = presetForChoice(editor, { node: published.node, prop: published.prop, value });
    if (preset) return applyPreset(preset);
    const node = graph?.getNode(published.node);
    const linked = linkWrites(editor, [{ node: published.node, prop: published.prop, value }], values);
    setStudioParameter(node, published.prop, value, recordOnce);
    // What its links drive goes into the same history step.
    for (const change of live(linked)) setStudioParameter(graph?.getNode(change.node), change.prop, change.value, recordOnce);
    syncValues();
  }

  /** The writes whose parameter this graph has: a published row whose node went writes nothing. */
  const live = (changes: { node: string; prop: string; value: unknown }[]) =>
    changes.filter(change => graph?.getNode(change.node)?.parameters.some(parameter => parameter.name === change.prop));

  /** A scripted button: everything it and the links write, as one undo step. `reset` returns to the values the graph was loaded with. */
  function press(id: string) {
    const button = editor?.buttons?.find(candidate => candidate.id === id);
    if (graph && button) applyChanges(live(idChanges(editor, buttonChanges(editor, button, values, loadedValues(graph)))));
  }

  /** Its own undo step, whatever edit came just before or after. */
  function revert(published: PublishedParameter, blank: unknown) {
    recorded = false;
    write(published, blank);
    recorded = false;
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
    const linked = live(linkWrites(editor, changes, values));
    recordHistory?.();
    for (const change of [...changes, ...linked]) setStudioParameter(graph.getNode(change.node), change.prop, change.value);
    recorded = false;
    version += 1;
    syncValues();
  }
</script>

<!-- Focusable by script only: a click on its empty space then puts Esc in the panel. -->
<div class="editor-panel" tabindex="-1" bind:this={panel} style={themeStyle(editor?.theme)}>
  {#if editor?.help}<p class="about">{editor.help}</p>{/if}
  {#if objects.length}
    <div class="strip" role="group" aria-label="Objects">
      <button class="chip" class:on={!listPicked && !picked} aria-pressed={!listPicked && !picked} on:click={() => pick(null)}>Scene</button>
      {#each objects as object (object.id)}
        <button class="chip" class:on={object.id === $editorSelection} aria-pressed={object.id === $editorSelection} title={object.help ?? ''}
          on:click={() => pick(object.id === $editorSelection ? null : object.id)}>{object.label ?? object.id}</button>
      {/each}
    </div>
  {/if}
  <div class="strip">
    {#each editor?.parameters?.some(parameter => parameter.appliesPresets) ? [] : presets as preset (preset.id)}
      <button class="chip" class:on={preset.id === $editorActive.preset} on:click={() => applyPreset(preset)}>{preset.label}</button>
    {/each}
    <span class="spacer"></span>
    {#if canBuild && editor?.parameters?.length && !replaced}
      <button class="chip" class:on={building} aria-pressed={building} title="Arrange the rows by dragging: groups, order, tabs, switches, X/Y/Z rows"
        on:click={() => { building = !building; end(); }}>Build panel</button>
    {/if}
    <button class="chip" title="Open a scene file" on:click={() => onAction?.('openScene')}>Open scene</button>
    <button class="chip" title="Save the published values as a scene" on:click={() => onAction?.('saveScene')}>Save scene</button>
  </div>
  {#if asking}
    {@const { preset, names } = asking}
    <div class="strip" role="group" aria-label="Apply {preset.label}">
      <span class="help">{preset.label} does not set {names}. Keep the items, or replace them with an empty list?</span>
      <button class="chip" on:click={() => applyPreset(preset, 'keep')}>Keep</button>
      <button class="chip" on:click={() => applyPreset(preset, 'replace')}>Replace</button>
      <button class="chip" on:click={() => { asking = null; version += 1; }}>Cancel</button>
    </div>
  {/if}
  {#if graph && editor?.lists?.length && !replaced}<EditorLists {graph} {editor} {version} {recordHistory} sceneEntry={!objects.length} />{/if}
  {#if groups.length === 0 && !editor?.lists?.length && !replaced}
    <p class="empty">No published parameters. Share a parameter from the Inspector in Studio to show it here.</p>
  {/if}
  {#if tabs.length || building}
    <div class="tabs" role="tablist" aria-label="Tabs">
      {#each tabs as name (name)}
        <button role="tab" class:on={name === shownTab} class:target={hovered === targetKey({ kind: 'tab', tab: name })} aria-selected={name === shownTab}
          on:click={() => { tab = name; }} on:dragover={(event) => over({ kind: 'tab', tab: name }, event)}
          on:dragleave={() => { hovered = ''; }} on:drop={(event) => drop({ kind: 'tab', tab: name }, event)}>{name}</button>
      {/each}
      {#if building}
        <form class="add-tab" on:submit|preventDefault={() => { const name = newTab; arrange(next => addTab(next, name)); newTab = ''; }}>
          <input aria-label="New tab" placeholder="New tab" bind:value={newTab} /><button type="submit">Add</button>
        </form>
      {/if}
    </div>
  {/if}
  {#each panelEntries(groups, groupState, editor?.collapsed) as entry (entry.key)}
    {#if building && editor}
      <div class="build-slot" role="group" aria-label="Drop before {entry.kind === 'heading' ? entry.key : 'this row'}" class:target={hovered === targetKey(slotOf(entry))}
        on:dragover={(event) => over(slotOf(entry), event)} on:dragleave={() => { hovered = ''; }} on:drop={(event) => drop(slotOf(entry), event)}>
        {#if entry.kind === 'heading'}
          <BuildHeadingBar key={entry.key} {editor} {tabs} apply={arrange} {start} {end} {over} {drop} />
        {:else}
          {#each entry.kind === 'line' ? entry.rows : [entry.row] as row (row.published.id)}
            <BuildParamBar parameter={row.published} all={editor.parameters ?? []} {headings} {tabs} joinable={typeof row.parameter?.value === 'number'}
              hidden={!shownIds.has(row.published.id)} apply={arrange} {start} {end} {over} {drop} />
          {/each}
        {/if}
        {@render drawn(entry)}
      </div>
    {:else}
      {@render drawn(entry)}
    {/if}
  {/each}
  {#if building && editor}
    <p class="build-slot ungrouped" class:target={hovered === targetKey({ kind: 'ungrouped' })}
      on:dragover={(event) => over({ kind: 'ungrouped' }, event)} on:dragleave={() => { hovered = ''; }} on:drop={(event) => drop({ kind: 'ungrouped' }, event)}>
      Drop a row here to take it out of its group. Drop it on a heading, a tab or a row's X/Y/Z slot to move it there.</p>
  {/if}
  {#snippet drawn(entry: PanelEntry<PublishedRow<any, any>>)}
    {#if entry.kind === 'heading'}
      {@const state = headingState(editor, entry.key, values)}
      <EditorGroupHeading name={entry.name} sub={entry.sub} count={entry.count} open={entry.open} onToggle={() => toggleGroup(entry.key, !entry.open)}
        switchOn={state.switchOn} disabled={state.disabled} locked={state.locked} onSwitch={(on) => flip(entry.key, on)} />
    {:else if entry.kind === 'line' && lineOff(entry.rows, entry.within) !== null}
      <EditorVectorRow name={entry.name} rows={entry.rows} disabled={lineOff(entry.rows, entry.within) === true} {write} />
    {:else}
      {#each entry.kind === 'line' ? entry.rows : [entry.row] as row (row.published.id)}
        {#if buttonIds.has(row.published.id)}
          <button class="chip scripted" title={row.published.help ?? ''} disabled={rowDisabled(editor, row.published, entry.within, values)}
            on:click={() => press(row.published.id)}>{row.published.label ?? row.published.id}</button>
        {:else}
          <EditorPublishedRow {row} {version} unloaded={graph?.getNode(row.published.node)?.parameters.length === 0} inherited={inherited[row.published.id]}
            disabled={rowDisabled(editor, row.published, entry.within, values)} {write} {revert} {recordOnce} onKeyed={syncValues} />
        {/if}
      {/each}
    {/if}
  {/snippet}
  {#if storage}
    <section>
      <h3>Versions <button class="chip" on:click={saveVersion}>Save version</button></h3>
      <EditorVersionRows adapter={storage} {versions} {current} error={versionError} run={versionAction}
        onOpen={openVersion} onFork={forkVersion} onRemoved={versionRemoved} />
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
    outline: none;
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

  .chip.scripted {
    display: block;
    margin: 4px 0;
    padding: 4px 8px;
    font-size: 11px;
  }

  .chip:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .chip:hover:not(:disabled),
  .chip.on {
    color: var(--text-primary);
    border-color: var(--editor-accent, var(--border-strong));
  }

  .about {
    margin: 0 0 8px;
    font-size: 11px;
    white-space: pre-line;
  }

  h3 {
    margin: 12px 0 2px;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }

  .tabs {
    display: flex;
    gap: 2px;
    margin: 4px 0 2px;
    border-bottom: 1px solid var(--border-faint);
  }

  .tabs button {
    padding: 4px 8px;
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    color: var(--text-tertiary);
    font-size: 11px;
    cursor: pointer;
  }

  .tabs button:hover,
  .tabs button.on {
    color: var(--text-primary);
  }

  .tabs button.on {
    border-bottom-color: var(--editor-accent, var(--border-strong));
  }

  .build-slot {
    border-top: 2px solid transparent;
  }

  .build-slot.target,
  .tabs button.target {
    border-top-color: var(--editor-accent, var(--accent));
  }

  .ungrouped {
    margin: 8px 0;
    padding: 6px;
    border: 1px dashed var(--border-subtle);
    font-size: 10px;
    color: var(--text-muted);
  }

  .add-tab {
    display: flex;
    gap: 2px;
    margin-left: auto;
  }

  .add-tab input,
  .add-tab button {
    width: auto;
    font-size: 10px;
  }

  .help,
  .empty {
    margin: 2px 0 6px;
    font-size: 10px;
    color: var(--text-disabled);
  }
</style>
