import { describe, expect, it } from 'vitest';
import { duplicateItem, moveItem, removeItem, renameItem } from '@/editor/lists/listItems';
import { addedItemId, itemLabel, readList, selectionAfterEdit, writableChanges } from '@/editor/lists/listSession';
import { fieldPort, fieldProp, fromWidget } from '@/editor/lists/listWidgets';
import type { EditorList } from '../packages/contracts/src/index.js';

const list: EditorList = { id: 'l', node: 'n', prop: 'p', labelField: 'name', fields: [{ key: 'name', control: 'text' }] };

describe('list selection across an edit', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  it('stays on a moved item and goes to the nearest one after a delete', () => {
    expect(selectionAfterEdit(list, items, moveItem(items, 0, 2), 'a')).toBe('a');
    expect(selectionAfterEdit(list, items, removeItem(items, 1, list), 'b')).toBe('c');
    expect(selectionAfterEdit(list, items, removeItem(items, 2, list), 'c')).toBe('b');
    expect(selectionAfterEdit(list, items.slice(0, 1), [], 'a')).toBeNull();
    expect(selectionAfterEdit(list, items, [], 'fixed:scene')).toBe('fixed:scene');
  });
  it('follows an item named by position, and one whose id was renamed', () => {
    const bare = [{ name: 'x' }, { name: 'y' }];
    expect(selectionAfterEdit(list, bare, moveItem(bare, 0, 1), '#0')).toBe('#1');
    const byId = { ...list, labelField: undefined };
    expect(selectionAfterEdit(byId, items, renameItem(items, 0, 'z', byId), 'a')).toBe('z');
  });
  it('finds the copy a duplicate made', () => {
    expect(addedItemId(list, items, duplicateItem(items, 0, list))).toBe('item-4');
  });
});

describe('list rows', () => {
  it('labels by name, then id, then position', () => {
    expect(itemLabel(list, { id: 'a', name: 'Ay' }, 0)).toBe('Ay');
    expect(itemLabel(list, { id: 'a', name: ' ' }, 0)).toBe('a');
    expect(itemLabel(list, {}, 2)).toBe('#2');
  });
  it('tells a missing prop from an empty list', () => {
    const graph = (names: string[]) => ({ getNode: () => ({ id: 'n', parameters: names.map(name => ({ name, value: '' })) }) });
    expect(readList(graph(['p']), list)).toMatchObject({ missing: false, parsed: { ok: true, items: [] } });
    expect(readList(graph([]), list).missing).toBe(true);
    const changes = [{ node: 'n', prop: 'p', value: 1 }, { node: 'n', prop: 'q', value: 2 }];
    expect(writableChanges(graph(['p']), changes)).toEqual({ writes: [changes[0]], missing: [changes[1]] });
  });
});

describe('list fields as widgets', () => {
  it('gives numbers a range and ints a whole step', () => {
    expect(fieldProp({ key: 'n', control: 'int', min: 1, max: 5 }, 2)).toMatchObject({ value: 2, params: { min: 1, max: 5, step: 1, integer: true } });
  });
  it('offers enabled options, keeping a disabled one that is in use', () => {
    const field = { key: 's', control: 'select' as const, options: ['a', { value: 'b', label: 'B', disabled: true }] };
    expect(fieldPort(field, 'a').options.choices).toEqual([{ value: 'a', label: 'a' }]);
    expect(fieldPort(field, 'b').options.choices).toHaveLength(2);
  });
  it('round-trips colours as hex, with alpha only when it is not opaque', () => {
    const field = { key: 'c', control: 'color' as const };
    expect(fieldPort(field, '#f0a').value).toBe('#ff00aa');
    expect(fromWidget(field, [1, 0, 0, 1])).toBe('#ff0000');
    expect(fromWidget(field, [1, 0, 0, 0.5])).toBe('#ff000080');
  });
});
