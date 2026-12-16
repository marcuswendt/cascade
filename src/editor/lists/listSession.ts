/**
 * The graph side of list editing: reads a list from its live prop, writes an
 * edit back as one value, and keeps the selection on its item across the edit.
 */
import type { Graph } from '@/nodes/Graph';
import type { EditorList } from '../../../packages/contracts/src/index.js';
import type { ParameterSource } from '../publishedRows';
import { setStudioParameter } from '../StudioParameterController';
import type { ListItem } from './listFields';
import { graphReader, itemIdOf, listText, parseListValue, serializeListValue, type Items, type ParsedList, type PropChange } from './listItems';

export interface ListView {
  readonly list: EditorList;
  /** The graph has no such node or prop, so there is nothing to write to. */
  readonly missing: boolean;
  readonly text: string;
  readonly parsed: ParsedList;
}

const hasProp = (graph: ParameterSource, node: string, prop: string) =>
  !!graph.getNode(node)?.parameters.some(parameter => parameter.name === prop);

/** The changes this graph can take, and those whose node or prop it lacks: a write to one of those throws partway. */
export function writableChanges(graph: ParameterSource, changes: readonly PropChange[]): { writes: PropChange[]; missing: PropChange[] } {
  const fits = (change: PropChange) => hasProp(graph, change.node, change.prop);
  return { writes: changes.filter(fits), missing: changes.filter(change => !fits(change)) };
}

export function readList(graph: ParameterSource, list: EditorList): ListView {
  const text = listText(graphReader(graph)(list.node, list.prop));
  return { list, missing: !hasProp(graph, list.node, list.prop), text, parsed: parseListValue(text, list) };
}

export function writeListText(graph: Graph, list: EditorList, text: string, record?: () => void): void {
  setStudioParameter(graph.getNode(list.node), list.prop, text, record);
}

/**
 * Applies a pure edit to the list as the graph holds it now. Null, with nothing
 * written or recorded, when the text does not parse or the edit changes nothing.
 */
export function editList(
  graph: Graph, list: EditorList, edit: (items: Items) => Items, record?: () => void,
): { before: Items; after: Items } | null {
  const { missing, parsed } = readList(graph, list);
  if (missing || !parsed.ok) return null;
  const before = parsed.items, after = edit(before), text = serializeListValue(after);
  if (text === serializeListValue(before)) return null;
  writeListText(graph, list, text, record);
  return { before, after };
}

/** What the outliner calls an item: its label, else its id, else its position. */
export function itemLabel(list: EditorList, item: ListItem, index: number): string {
  const label = list.labelField ? item[list.labelField] : undefined;
  return (typeof label === 'string' && label.trim()) || typeof label === 'number' ? String(label) : itemIdOf(list, item, index);
}

export function itemIndex(list: EditorList, items: Items, itemId: string | null): number {
  return items.findIndex((item, index) => itemIdOf(list, item, index) === itemId);
}

/** The id of the item an add or duplicate put in. */
export function addedItemId(list: EditorList, before: Items, after: Items): string | null {
  const index = after.findIndex(item => !before.includes(item));
  return index < 0 ? null : itemIdOf(list, after[index], index);
}

/**
 * The selected id after an edit. The pure edits keep untouched items by
 * reference, so a moved item is found by identity (one without an id is named
 * by its position, which the move changed); an edited item stays at its index;
 * a deleted one hands over to its nearest neighbour.
 */
export function selectionAfterEdit(list: EditorList, before: Items, after: Items, itemId: string | null): string | null {
  const from = itemIndex(list, before, itemId);
  if (from < 0) return itemId;
  const kept = after.indexOf(before[from]);
  const index = kept >= 0 ? kept : Math.min(from, after.length - 1);
  return index < 0 ? null : itemIdOf(list, after[index], index);
}
