/**
 * One item's fields: defaults, checked and clamped values, which fields show,
 * and the cycle a shortcut makes. Pure; nothing here touches the graph.
 */
import { isVisible } from '@cascade/runtime/editor';
import { listFieldProblem, listOptionValues } from '../../../packages/contracts/src/index.js';
import type { EditorList, EditorListField, PublishedParameter } from '../../../packages/contracts/src/index.js';

export type ListItem = Record<string, unknown>;
export type FieldValue = { ok: true; value: unknown } | { ok: false; error: string };

export function findField(list: EditorList, key: string): EditorListField | undefined {
  return list.fields.find(field => field.key === key);
}

const clampTo = (value: number, min = -Infinity, max = Infinity) => Math.min(max, Math.max(min, value));

/** `value` as the field stores it: ints rounded, numbers and vector components held in range; an error when it is another type. */
export function checkFieldValue(field: EditorListField, value: unknown): FieldValue {
  const { min, max } = field;
  if (field.control === 'int' && typeof value === 'number' && Number.isFinite(value)) {
    const low = min === undefined ? undefined : Math.ceil(min), high = max === undefined ? undefined : Math.floor(max);
    return { ok: true, value: clampTo(Math.round(value), low, high) };
  }
  const problem = listFieldProblem(field, value);
  if (problem) return { ok: false, error: `${field.label ?? field.key}: ${problem}, got ${JSON.stringify(value)}` };
  if (value === null) return { ok: true, value };
  if (field.control === 'number') return { ok: true, value: clampTo(value as number, min, max) };
  if (field.control === 'vector') return { ok: true, value: (value as number[]).map(part => clampTo(part, min, max)) };
  return { ok: true, value };
}

/** What the field holds before anyone edits it: the list's default, else the field's, else null where it inherits or the control's zero. */
export function fieldDefault(list: EditorList, field: EditorListField): unknown {
  const blank = field.inherits ? null : {
    number: 0, int: 0, toggle: false, color: '#000000', text: '',
    select: listOptionValues(field, true)[0] ?? listOptionValues(field)[0] ?? '',
    vector: Array.from({ length: field.length ?? 3 }, () => 0),
  }[field.control];
  const declared = list.defaults?.[field.key] ?? field.default ?? blank;
  const checked = checkFieldValue(field, declared);
  return checked.ok ? checked.value : declared;
}

/** The item with fields it does not store filled in from their defaults. */
function filled(list: EditorList, item: ListItem): ListItem {
  return { ...Object.fromEntries(list.fields.map(field => [field.key, fieldDefault(list, field)])), ...item };
}

/** The fields whose `visibleWhen` holds on this item, by the same rule as published parameters. */
export function visibleFields(list: EditorList, item: ListItem): EditorListField[] {
  const values = filled(list, item);
  return list.fields.filter(field => isVisible({ visibleWhen: field.visibleWhen } as PublishedParameter, values));
}

/** A select field's value `step` choices along, wrapping and skipping disabled ones; undefined when the field cannot cycle. */
export function cycleFieldValue(list: EditorList, item: ListItem, key: string, step: number): string | undefined {
  const field = findField(list, key);
  if (field?.control !== 'select') return undefined;
  const values = listOptionValues(field, true), n = values.length;
  if (!n) return undefined;
  const at = values.indexOf(filled(list, item)[key] as string);
  return values[((Math.max(at, step > 0 ? -1 : 0) + step) % n + n) % n];
}
