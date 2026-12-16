/**
 * An `editor.lists` value as items, and the edits the outliner makes to them.
 * Every edit is pure: it returns a new array, or the same array when there is
 * nothing to do (at `max`, at `min`, no such item), so a caller can skip the
 * graph write and its undo step by comparing references.
 */
import type { EditorList } from '../../../packages/contracts/src/index.js';
import type { ParameterSource } from '../publishedRows';
import { checkFieldValue, fieldDefault, findField, type ListItem } from './listFields';

export type Items = readonly ListItem[];
export type ParsedList = { ok: true; items: ListItem[] } | { ok: false; error: string };
export type EditedList = { ok: true; items: Items } | { ok: false; error: string };

/** One prop write, as the graph takes it. A list's value is always its whole text. */
export type PropChange = { node: string; prop: string; value: unknown };
/** A prop's current value by node and prop name; undefined when the graph lacks it. */
export type ReadProp = (node: string, prop: string) => unknown;

export function graphReader(graph: ParameterSource): ReadProp {
  return (node, prop) => (graph.getNode(node)?.parameters.find(parameter => parameter.name === prop) as { value?: unknown } | undefined)?.value;
}

const isItem =(value: unknown): value is ListItem => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Items from already-parsed JSON. */
export function listItemsFrom(value: unknown, list: EditorList): ParsedList {
  const name = list.label ?? list.id;
  if (!Array.isArray(value)) return { ok: false, error: `${name}: expected a JSON list` };
  const bad = value.findIndex(item => !isItem(item));
  return bad < 0 ? { ok: true, items: value } : { ok: false, error: `${name}: item ${bad + 1} is not an object` };
}

/** The prop's text as items. Blank text is an empty list; anything malformed is an error, never a throw. */
export function parseListValue(text: string, list: EditorList): ParsedList {
  if (!text.trim()) return { ok: true, items: [] };
  try {
    return listItemsFrom(JSON.parse(text), list);
  } catch (cause) {
    return { ok: false, error: `${list.label ?? list.id}: ${(cause as Error).message}` };
  }
}

/** A prop value as list text: unset is blank, and an array a JSON prop already holds is written out. */
export function listText(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
}

export function serializeListValue(items: Items): string {
  return JSON.stringify(items);
}

const idFieldOf = (list: EditorList) => list.idField ?? 'id';
const hasId = (value: unknown): value is string | number => typeof value === 'number' || (typeof value === 'string' && value !== '');

/** The id a selection holds for the item: its `idField`, else its position (`#0`). */
export function itemIdOf(list: EditorList, item: ListItem, index: number): string {
  const id = item[idFieldOf(list)];
  return hasId(id) ? String(id) : `#${index}`;
}

/** An unused id: one past the highest when the list's ids are numbers, else a free `item-N`. */
export function nextItemId(items: Items, list: EditorList): string | number {
  const ids = items.map(item => item[idFieldOf(list)]).filter(hasId);
  const control = findField(list, idFieldOf(list))?.control;
  const numeric = ids.length ? ids.every(id => typeof id === 'number') : control === 'int' || control === 'number';
  if (numeric) return Math.floor(Math.max(0, ...(ids as number[]))) + 1;
  const taken = new Set(ids.map(String));
  let n = items.length + 1;
  while (taken.has(`item-${n}`)) n++;
  return `item-${n}`;
}

/** Field defaults, then the list's `defaults`, then an id unused in `items`. */
export function newItem(list: EditorList, items: Items = []): ListItem {
  return {
    ...Object.fromEntries(list.fields.map(field => [field.key, fieldDefault(list, field)])),
    ...Object.fromEntries(Object.entries(list.defaults ?? {}).filter(([key]) => !findField(list, key))),
    [idFieldOf(list)]: nextItemId(items, list),
  };
}

const isFull = (items: Items, list: EditorList) => items.length >= (list.max ?? Infinity);

export function addItem(items: Items, list: EditorList): Items {
  return isFull(items, list) ? items : [...items, newItem(list, items)];
}

/** A copy with its own id, placed after the original. */
export function duplicateItem(items: Items, index: number, list: EditorList): Items {
  const source = items[index];
  if (!source || isFull(items, list)) return items;
  const copy = { ...structuredClone(source), [idFieldOf(list)]: nextItemId(items, list) };
  return [...items.slice(0, index + 1), copy, ...items.slice(index + 1)];
}

export function removeItem(items: Items, index: number, list: EditorList): Items {
  return !items[index] || items.length <= (list.min ?? 0) ? items : items.filter((_, at) => at !== index);
}

function withKey(items: Items, index: number, key: string, value: unknown): Items {
  return items.map((item, at) => (at === index ? { ...item, [key]: value } : item));
}

const idTaken = (items: Items, index: number, id: unknown, list: EditorList) =>
  items.some((item, at) => at !== index && itemIdOf(list, item, at) === String(id));

/**
 * Writes the label. A list without a `labelField` renames the id itself, so a
 * blank or already used id, or text for a numeric id, leaves the items as they are.
 */
export function renameItem(items: Items, index: number, label: string, list: EditorList): Items {
  const item = items[index];
  if (!item) return items;
  const key = list.labelField ?? idFieldOf(list);
  if (key !== idFieldOf(list)) return withKey(items, index, key, label);
  const id = typeof item[key] === 'number' ? Number(label) : label;
  if (!label.trim() || Number.isNaN(id) || idTaken(items, index, id, list)) return items;
  return withKey(items, index, key, id);
}

/** Moves an item to position `to`, held inside the list. */
export function moveItem(items: Items, from: number, to: number): Items {
  const item = items[from];
  const at = Math.min(items.length - 1, Math.max(0, to));
  if (!item || at === from) return items;
  const rest = items.filter((_, index) => index !== from);
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** Sets one declared field, rounded and clamped to its range; a bad value, unknown field or used id is an error. */
export function setItemField(items: Items, index: number, key: string, value: unknown, list: EditorList): EditedList {
  const field = findField(list, key);
  if (!items[index]) return { ok: false, error: `${list.label ?? list.id} has no item ${index + 1}` };
  if (!field) return { ok: false, error: `${list.label ?? list.id} has no field ${key}` };
  const checked = checkFieldValue(field, value);
  if (!checked.ok) return checked;
  if (key === idFieldOf(list) && (!hasId(checked.value) || idTaken(items, index, checked.value, list)))
    return { ok: false, error: `${field.label ?? key}: ${JSON.stringify(checked.value)} is blank or already used` };
  return { ok: true, items: withKey(items, index, key, checked.value) };
}

/** Shows or hides an item; nothing changes on a list without a `showField`. */
export function setItemShown(items: Items, index: number, shown: boolean, list: EditorList): Items {
  return list.showField && items[index] ? withKey(items, index, list.showField, shown) : items;
}
