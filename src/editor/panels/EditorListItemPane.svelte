<script lang="ts">
  /**
   * The selected entry of a list: an item's visible fields, or a fixed entry's
   * published parameters. A gesture (a scrub, a colour drag, a typed value) is
   * one undo step; a pick, a tick and a reset are one each.
   */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { EditorDeclaration, EditorListField, PublishedParameter } from '../../../packages/contracts/src/index.js';
  import { groupsForObject, publishedChoices, publishedParameterGroups, publishedRange, publishedRows, publishedValues, visibleGroups } from '../publishedRows';
  import { inheritedRows, liveEffectiveValues, sourceLabel } from '../inheritedRows';
  import { fieldDefault, visibleFields, type ListItem } from '../lists/listFields';
  import { setItemField } from '../lists/listItems';
  import { editList, itemIndex, itemLabel, readList, selectionAfterEdit, type ListView } from '../lists/listSession';
  import ParameterRow from '../ParameterRow.svelte';
  import { setStudioParameter } from '../StudioParameterController';
  import { editorSelection } from '../stores/editorSelection';
  import { panelEntries, readGroupState, writeGroupState, type GroupState } from '../editorGroups';
  import EditorGroupHeading from './EditorGroupHeading.svelte';
  import EditorListFieldRow from './EditorListFieldRow.svelte';
  import EditorListRepair from './EditorListRepair.svelte';

  export let graph: Graph;
  export let editor: EditorDeclaration;
  export let view: ListView;
  export let itemId: string;
  export let recordHistory: () => void;
  export let onWritten: () => void;

  const ATOMIC: readonly EditorListField['control'][] = ['select', 'toggle', 'text'];

  $: list = view.list;
  $: entry = list.fixed?.find(fixed => `fixed:${fixed.id}` === itemId);
  $: items = view.parsed.ok ? view.parsed.items : [];
  $: index = itemIndex(list, items, itemId);
  $: item = items[index] as ListItem | undefined;
  // `view` is a new object after every write and undo, which re-reads the rows.
  $: own = view ? publishedValues(graph, editor) : {};
  $: values = liveEffectiveValues(graph, editor, own);
  $: inherited = inheritedRows(graph, editor, own);
  $: groups = entry?.parameters.length
    ? publishedRows(graph, visibleGroups(groupsForObject(publishedParameterGroups(editor), entry as { id: string }), values))
    : [];
  /** Headings start open here, whatever `collapsed` says of the scene, and remember what was toggled per entry. */
  $: stateId = `${editor.id}:${list.id}:${itemId}`;
  let groupState: GroupState = {};
  $: groupState = readGroupState(stateId);
  function toggleGroup(key: string, open: boolean) {
    groupState = { ...groupState, [key]: open };
    writeGroupState(stateId, groupState);
  }
  /** A field the item leaves to a published parameter: that one's label, and its value while the item holds none. */
  const sourceOf = (field: EditorListField) => editor.parameters?.find(parameter => parameter.id === field.inherits);
  const inheritance = (source: PublishedParameter | undefined, value: unknown) => source && { from: sourceLabel(source), blank: value == null };
  const shownValue = (field: EditorListField, current: ListItem, published: Record<string, unknown>) =>
    current[field.key] ?? (sourceOf(field) ? published[field.inherits!] : fieldDefault(list, field));

  let errors: Record<string, string> = {};
  $: if (itemId) errors = {};

  let recorded = false;
  /** The list text this gesture last wrote: anything else there now means an undo or another writer came between. */
  let lastText: string | null = null;
  let lastField = '';
  const release =() => { recorded = false; };
  function recordOnce() {
    if (!recorded) recordHistory();
    recorded = true;
  }
  onMount(() => {
    window.addEventListener('mouseup', release);
    window.addEventListener('pointerup', release);
    return () => { window.removeEventListener('mouseup', release); window.removeEventListener('pointerup', release); };
  });

  function write(field: EditorListField, value: unknown, atomic = ATOMIC.includes(field.control)) {
    if (atomic || field.key !== lastField || readList(graph, list).text !== lastText) release();
    lastField = field.key;
    let error = '';
    const result = editList(graph, list, current => {
      const edited = setItemField(current, itemIndex(list, current, itemId), field.key, value, list);
      if (!edited.ok) error = edited.error;
      return edited.ok ? edited.items : current;
    }, recordOnce);
    errors = { ...errors, [field.key]: error };
    if (atomic) release();
    if (!result) return;
    lastText = readList(graph, list).text;
    const next = selectionAfterEdit(list, result.before, result.after, itemId);
    if (next !== null && next !== itemId) editorSelection.set({ nodeId: list.node, prop: list.prop, itemId: next });
    onWritten();
  }

  function writePublished(published: PublishedParameter, value: unknown) {
    setStudioParameter(graph.getNode(published.node), published.prop, value, recordOnce);
    onWritten();
  }

  function resetter(field: EditorListField, current: ListItem): (() => void) | undefined {
    const value = fieldDefault(list, field);
    const isDefault = current[field.key] === undefined || JSON.stringify(current[field.key]) === JSON.stringify(value);
    return isDefault || field.key === (list.idField ?? 'id') ? undefined : () => write(field, value, true);
  }
</script>

{#if entry}
  <section aria-label={entry.label} on:change={release} on:focusout={release}>
    <h3>{entry.label}</h3>
    {#each panelEntries(groups, groupState, undefined) as shown (shown.key)}
      {#if shown.kind === 'heading'}
        <EditorGroupHeading name={shown.name} sub={shown.sub} count={shown.count} open={shown.open} onToggle={() => toggleGroup(shown.key, !shown.open)} />
      {:else}
        {#each shown.kind === 'line' ? shown.rows : [shown.row] as row (row.published.id)}
          {#if row.node && row.parameter}
            <ParameterRow compact
              node={row.node} parameter={row.parameter} label={row.published.label} control={row.published.control}
              range={publishedRange(row.published, row.parameter.options ?? {})} choices={publishedChoices(row.published)}
              onChange={(value) => writePublished(row.published, value)} onRecordHistory={recordOnce}
              inherited={inherited[row.published.id]} onRevert={(blank) => { release(); writePublished(row.published, blank); release(); }}
            />
          {/if}
        {/each}
      {/if}
    {/each}
  </section>
{:else if !view.missing && !view.parsed.ok}
  <EditorListRepair {graph} {view} {recordHistory} {onWritten} />
{:else if item}
  <section aria-label="Selected item" on:change={release} on:focusout={release}>
    <h3>{itemLabel(list, item, index)}</h3>
    {#key itemId}
      {#each visibleFields(list, item) as field (field.key)}
        <EditorListFieldRow compact
          {field} value={shownValue(field, item, values)} error={errors[field.key]}
          inherited={inheritance(sourceOf(field), item[field.key])}
          onReset={resetter(field, item)} onChange={(value) => write(field, value)}
        />
      {/each}
    {/key}
  </section>
{/if}

<style>
  h3 { margin: 10px 0 2px; font-size: 11px; color: var(--text-primary); }
</style>
