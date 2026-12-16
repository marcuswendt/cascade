import { describe, expect, it } from 'vitest';
import { presetForChoice, validateEditorKeys, type EditorDeclaration, type EditorList } from '../packages/contracts/src/index.js';
import { applyParametersJson, copyParametersJson } from '@/editor/lists/listExchange';
import { cycleFieldValue, visibleFields } from '@/editor/lists/listFields';
import {
  addItem, duplicateItem, graphReader, itemIdOf, listText, moveItem, newItem, nextItemId, parseListValue, removeItem, renameItem,
  serializeListValue, setItemField, setItemShown,
} from '@/editor/lists/listItems';
import { applyListChoice, presetListChanges, presetListsNeedingChoice } from '@/editor/lists/listPresets';
import { fieldShortcutChange } from '@/editor/lists/listShortcut';

const list: EditorList = {
  id: 'objects',
  node: 'pulse',
  prop: 'objects',
  labelField: 'name',
  showField: 'on',
  max: 3,
  fields: [
    { key: 'name', control: 'text', default: 'Object' },
    { key: 'on', control: 'toggle', default: true },
    { key: 'shape', control: 'select', options: ['sphere', { value: 'box', label: 'Box' }, { value: 'torus', label: 'Torus', disabled: true }] },
    { key: 'radius', control: 'number', min: 0.1, max: 2, visibleWhen: { param: 'shape', equals: 'sphere' } },
    { key: 'sides', control: 'int', min: 3, max: 12, visibleWhen: [{ param: 'shape', not: ['sphere'] }, { param: 'on', in: [true] }] },
    { key: 'tint', control: 'color' },
    { key: 'at', control: 'vector', min: -1, max: 1 },
  ],
  defaults: { radius: 0.5 },
  fixed: [{ id: 'scene', label: 'Scene', parameters: ['density'] }],
};

const editor: EditorDeclaration = {
  id: 'demo',
  parameters: [
    { id: 'density', node: 'pulse', prop: 'density', control: 'number' },
    { id: 'glow', node: 'pulse', prop: 'glow', control: 'bool' },
    { id: 'look', node: 'pulse', prop: 'look', options: ['a', 'b', 'c'] },
  ],
  lists: [list],
};

const codes = (lists: unknown) => validateEditorKeys({ ...editor, lists } as never).map(issue => issue.code);
const withField = (field: object) => codes([{ ...list, defaults: {}, fields: [...list.fields, field] }]);

describe('Editor lists: validation', () => {
  it('accepts a full declaration and one with only the required keys', () => {
    expect(codes([list])).toEqual([]);
    expect(codes([{ id: 'l', node: 'n', prop: 'p', fields: [] }])).toEqual([]);
    expect(codes(undefined)).toEqual([]);
  });

  it('reports malformed lists without throwing', () => {
    expect(codes({})).toEqual(['lists/shape']);
    expect(codes([null, { node: 'n' }])).toEqual(['lists/id', 'lists/id']);
    expect(codes([list, list])).toEqual(['lists/duplicate-id']);
    expect(codes([{ ...list, node: '' }])).toEqual(['lists/target']);
    expect(codes([{ ...list, min: 4 }])).toEqual(['lists/count']);
    expect(codes([{ ...list, max: 1.5 }])).toEqual(['lists/count']);
    expect(codes([{ id: 'l', node: 'n', prop: 'p' }])).toEqual(['lists/fields']);
  });

  it('checks fields, their defaults and the fields a list names', () => {
    expect(withField({ control: 'text' })).toEqual(['lists/field-key']);
    expect(withField({ key: 'name', control: 'text' })).toEqual(['lists/duplicate-field']);
    expect(withField({ key: 'x', control: 'dial' })).toEqual(['lists/control']);
    expect(withField({ key: 'x', control: 'select' })).toEqual(['lists/options']);
    expect(withField({ key: 'x', control: 'number', min: 2, max: 1 })).toEqual(['lists/range']);
    expect(withField({ key: 'x', control: 'text', visibleWhen: { param: 'nope', equals: 1 } })).toEqual(['lists/visible-when']);
    const bad: [string, unknown, object?][] = [
      ['number', '1'], ['int', 1.5], ['toggle', 1], ['text', 1], ['color', '#12'], ['vector', [0, 0]], ['select', 'z', { options: ['a'] }],
    ];
    for (const [control, value, rest] of bad) expect(withField({ key: 'x', control, default: value, ...rest }), control).toEqual(['lists/default']);
    expect(withField({ key: 'x', control: 'vector', length: 2, default: [0, 0] })).toEqual([]);
    expect(codes([{ ...list, defaults: { radius: 'big' } }])).toEqual(['lists/default']);
    expect(codes([{ ...list, idField: 'uid' }])).toEqual(['lists/named-field']);
    expect(codes([{ ...list, showField: 'name' }])).toEqual(['lists/named-field']);
  });

  it('checks fixed entries against the published parameters', () => {
    const fixed = (...entries: object[]) => codes([{ ...list, fixed: entries }]);
    expect(fixed({ id: '', label: 'A', parameters: [] })).toEqual(['lists/fixed']);
    expect(fixed({ id: 'a', label: 'A', parameters: [] }, { id: 'a', label: 'B', parameters: [] })).toEqual(['lists/duplicate-fixed']);
    expect(fixed({ id: 'a', label: 'A', parameters: ['nope'] })).toEqual(['lists/fixed-parameter']);
  });

  it('checks a fixed entry\'s visibleWhen: published ids and list ids are known', () => {
    const when = (visibleWhen: unknown) => codes([{ ...list, fixed: [{ id: 'a', label: 'A', parameters: [], visibleWhen }] }]);
    expect(when([{ param: 'density', gt: 0 }, { param: 'objects', equals: 0 }])).toEqual([]);
    expect(when({ param: 'nope', equals: 1 })).toEqual(['lists/visible-when']);
    expect(when({ param: 'density', above: 1 })).toEqual(['lists/visible-when']);
  });
});

const two = [{ id: 'a', name: 'A', shape: 'sphere' }, { id: 'b', name: 'B', shape: 'box' }];
const ids = (items: readonly Record<string, unknown>[]) => items.map(item => item.id);

describe('Editor lists: values', () => {
  it('parses, reports malformed text and writes back the same text', () => {
    const text = serializeListValue(two);
    expect(parseListValue(text, list)).toEqual({ ok: true, items: two });
    expect(parseListValue('  ', list)).toEqual({ ok: true, items: [] });
    for (const bad of ['[{', '{}', 'null', '[1]', '[[]]', '[null]']) expect(parseListValue(bad, list).ok, bad).toBe(false);
    expect(listText(undefined)).toBe('');
    expect(listText(two)).toBe(text);
  });

  it('identifies items and finds unused ids', () => {
    expect(itemIdOf(list, { id: 7 }, 0)).toBe('7');
    expect(itemIdOf(list, {}, 2)).toBe('#2');
    expect(itemIdOf({ ...list, idField: 'name' }, two[0], 0)).toBe('A');
    expect(nextItemId([{ id: 2 }, { id: 9 }], list)).toBe(10);
    expect(nextItemId([{ id: 'item-2' }], list)).toBe('item-3');
    expect(nextItemId([], list)).toBe('item-1');
    expect(nextItemId([], { ...list, fields: [{ key: 'id', control: 'int' }] })).toBe(1);
  });

  it('starts a new item from control, field and list defaults, in range', () => {
    expect(newItem(list)).toEqual({
      id: 'item-1', name: 'Object', on: true, shape: 'sphere', radius: 0.5, sides: 3, tint: '#000000', at: [0, 0, 0],
    });
  });
});

describe('Editor lists: edits', () => {
  it('adds and duplicates up to max, with new ids, without touching the original', () => {
    const before = structuredClone(two);
    const three = duplicateItem(two, 0, list);
    expect(ids(three)).toEqual(['a', 'item-3', 'b']);
    expect(three[1]).toMatchObject({ name: 'A', shape: 'sphere' });
    expect(addItem(three, list)).toBe(three);
    expect(duplicateItem(three, 0, list)).toBe(three);
    expect(ids(addItem(two, list))).toEqual(['a', 'b', 'item-3']);
    const many = duplicateItem(duplicateItem(two, 0, { ...list, max: 9 }), 0, { ...list, max: 9 });
    expect(new Set(ids(many)).size).toBe(4);
    expect(two).toEqual(before);
  });

  it('removes down to min and moves within the list', () => {
    expect(ids(removeItem(two, 0, list))).toEqual(['b']);
    expect(removeItem(two, 0, { ...list, min: 2 })).toBe(two);
    expect(removeItem(two, 5, list)).toBe(two);
    const three = addItem(two, list);
    expect(ids(moveItem(three, 0, 99))).toEqual(['b', 'item-3', 'a']);
    expect(ids(moveItem(three, 2, -4))).toEqual(['item-3', 'a', 'b']);
    expect(moveItem(three, 1, 1)).toBe(three);
  });

  it('renames the label, or a free id when the list has no label field', () => {
    expect(renameItem(two, 0, 'Core', list)[0]).toMatchObject({ id: 'a', name: 'Core' });
    const plain = { ...list, labelField: undefined };
    expect(ids(renameItem(two, 0, 'core', plain))).toEqual(['core', 'b']);
    expect(renameItem(two, 0, 'b', plain)).toBe(two);
    expect(renameItem(two, 0, ' ', plain)).toBe(two);
  });

  it('sets fields rounded and clamped, and refuses what does not fit', () => {
    const set = (key: string, value: unknown) => {
      const result = setItemField(two, 0, key, value, list);
      return result.ok ? result.items[0][key] : result.error;
    };
    expect(set('radius', 9)).toBe(2);
    expect(set('sides', 4.6)).toBe(5);
    expect(set('sides', 99)).toBe(12);
    expect(set('at', [5, 0, -5])).toEqual([1, 0, -1]);
    expect(set('shape', 'box')).toBe('box');
    expect(set('shape', 'cone')).toMatch(/one of its options/);
    expect(set('radius', NaN)).toMatch(/expected a number/);
    expect(set('nope', 1)).toMatch(/no field nope/);
    expect(setItemField(two, 4, 'radius', 1, list).ok).toBe(false);
  });

  it('shows and hides only when the list declares showField', () => {
    expect(setItemShown(two, 1, false, list)[1]).toMatchObject({ on: false });
    expect(setItemShown(two, 1, false, { ...list, showField: undefined })).toBe(two);
  });
});

describe('Editor lists: fields', () => {
  it('shows fields by the item values, unset ones counting as their default', () => {
    const keys = (item: Record<string, unknown>) => visibleFields(list, item).map(field => field.key);
    expect(keys({ shape: 'sphere' })).toEqual(['name', 'on', 'shape', 'radius', 'tint', 'at']);
    expect(keys({ shape: 'box' })).toContain('sides');
    expect(keys({ shape: 'box', on: false })).not.toContain('sides');
    expect(keys({})).toContain('radius');
  });

  it('cycles a select, wrapping and skipping disabled options', () => {
    expect(cycleFieldValue(list, { shape: 'sphere' }, 'shape', 1)).toBe('box');
    expect(cycleFieldValue(list, { shape: 'box' }, 'shape', 1)).toBe('sphere');
    expect(cycleFieldValue(list, { shape: 'sphere' }, 'shape', -1)).toBe('box');
    expect(cycleFieldValue(list, {}, 'radius', 1)).toBeUndefined();
  });
});

const graphOf = (props: Record<string, unknown>) => ({
  getNode: (id: string) => id === 'pulse' ? { id, parameters: Object.entries(props).map(([name, value]) => ({ name, value })) } : null,
});

describe('Editor lists: field shortcut', () => {
  const shortcut = { key: 'Mod+ArrowRight', param: 'objects', cycle: 1, field: 'shape' };
  const graph = graphOf({ objects: serializeListValue(two), look: 'a' });
  const pick = (itemId: string) => ({ nodeId: 'pulse', prop: 'objects', itemId });

  it('needs a cycle, a list and a select field of it', () => {
    const check = (change: object) => validateEditorKeys({ ...editor, shortcuts: [{ ...shortcut, ...change }] } as never).map(issue => issue.code);
    expect(check({})).toEqual([]);
    expect(check({ param: 'look' })).toEqual(['lists/shortcut-field']);
    expect(check({ field: 'radius' })).toEqual(['lists/shortcut-field']);
    expect(check({ cycle: undefined, step: 1 })).toEqual(['lists/shortcut-field']);
    expect(check({ field: undefined })).toEqual(['editor/shortcut-parameter']);
  });

  it('cycles the selected item only', () => {
    const change = fieldShortcutChange(editor, shortcut, pick('b'), graph)!;
    expect(change).toMatchObject({ node: 'pulse', prop: 'objects' });
    expect(JSON.parse(change.value as string)).toEqual([two[0], { ...two[1], shape: 'sphere' }]);
  });

  it('falls back to the published parameter without a selected item', () => {
    const same: EditorDeclaration = { ...editor, parameters: [{ id: 'objects', node: 'pulse', prop: 'look', options: ['a', 'b'] }] };
    for (const selection of [null, pick('fixed:scene'), pick('gone'), { ...pick('b'), nodeId: 'other' }]) {
      expect(fieldShortcutChange(same, shortcut, selection, graph)).toEqual({ node: 'pulse', prop: 'look', value: 'b' });
      expect(fieldShortcutChange(editor, shortcut, selection, graph)).toBeNull();
    }
  });

  it('takes the list by `list`, so `param` can be another parameter', () => {
    const named = { key: 'Mod+ArrowRight', list: 'objects', field: 'shape', param: 'look', cycle: 1 };
    const check = (change: object) => validateEditorKeys({ ...editor, shortcuts: [{ ...named, ...change }] } as never).map(issue => issue.code);
    expect(check({})).toEqual([]);
    expect(check({ list: 'nope' })).toEqual(['lists/shortcut-field']);
    expect(check({ param: 'nope' })).toEqual(['editor/shortcut-parameter']);
    expect(fieldShortcutChange(editor, named, pick('b'), graph)!.prop).toBe('objects');
    expect(fieldShortcutChange(editor, named, null, graph)).toEqual({ node: 'pulse', prop: 'look', value: 'b' });
  });
});

describe('Editor lists: fields that inherit', () => {
  const inheriting: EditorList = { ...list, defaults: {}, fields: [...list.fields, { key: 'fog', control: 'number', min: 0, max: 1, inherits: 'density' }] };

  it('starts null, takes a value in range and goes back to null', () => {
    expect(codes([inheriting])).toEqual([]);
    expect(withField({ key: 'x', control: 'number', inherits: 'nope' })).toEqual(['lists/inherits']);
    expect(newItem(inheriting)).toMatchObject({ fog: null });
    const set = (value: unknown) => setItemField(two, 0, 'fog', value, inheriting);
    expect(set(4)).toMatchObject({ ok: true, items: [{ fog: 1 }, {}] });
    expect(set(null)).toMatchObject({ ok: true, items: [{ fog: null }, {}] });
    expect(setItemField(two, 0, 'radius', null, inheriting).ok).toBe(false);
  });
});

describe('Parameters that apply presets', () => {
  const presets: EditorDeclaration['presets'] = [{ id: 'one', label: 'One', values: { look: 'a', density: 1 } }, { id: 'two', label: 'Two', values: { look: 'b' } }];
  const choosing: EditorDeclaration = { ...editor, presets, parameters: editor.parameters!.map(p => (p.id === 'look' ? { ...p, appliesPresets: true } : p)) };
  const look = (value: unknown) => ({ node: 'pulse', prop: 'look', value });

  it('stands for the preset that holds the choice, and only on that parameter', () => {
    expect(presetForChoice(choosing, look('b'))?.id).toBe('two');
    expect(presetForChoice(choosing, look('c'))).toBeUndefined();
    expect(presetForChoice(choosing, { node: 'pulse', prop: 'density', value: 1 })).toBeUndefined();
    expect(presetForChoice(editor, look('b'))).toBeUndefined();
  });
});

describe('Editor lists: presets keep or replace', () => {
  const preset = (values: object, keep?: string[]) => ({ id: 'p', label: 'P', values, keep }) as never;
  const holding = (value: unknown) => () => value;

  it('asks only about lists with items that the preset neither sets nor keeps', () => {
    const asked = (p: never, value: unknown) => presetListsNeedingChoice(editor, p, holding(value)).map(entry => entry.id);
    const text = serializeListValue(two);
    expect(asked(preset({ glow: true }), text)).toEqual(['objects']);
    expect(asked(preset({ objects: [] }), text)).toEqual([]);
    expect(asked(preset({}, ['objects']), text)).toEqual([]);
    for (const none of ['[]', '', undefined, '[{']) expect(asked(preset({}), none)).toEqual([]);
  });

  it('replaces with an empty list, keeps by writing nothing, and writes the lists a preset sets', () => {
    expect(applyListChoice([list], 'replace')).toEqual([{ node: 'pulse', prop: 'objects', value: '[]' }]);
    expect(applyListChoice([list], 'keep')).toEqual([]);
    const written = [{ node: 'pulse', prop: 'objects', value: serializeListValue(two) }];
    expect(presetListChanges(editor, preset({ objects: two, glow: true }))).toEqual(written);
    expect(presetListChanges(editor, preset({ objects: serializeListValue(two) }))).toEqual(written);
    expect(presetListChanges(editor, preset({ glow: true }))).toEqual([]);
  });
});

describe('Editor lists: copy and apply JSON', () => {
  const read = graphReader(graphOf({ density: 0.4, glow: true, look: 'b', objects: serializeListValue(two) }));
  const failure = (value: unknown) => {
    const result = applyParametersJson(editor, typeof value === 'string' ? value : JSON.stringify(value));
    return result.ok ? 'applied' : result.error;
  };

  it('round-trips published values and lists', () => {
    const text = copyParametersJson(editor, read);
    expect(JSON.parse(text)).toEqual({ density: 0.4, glow: true, look: 'b', objects: two });
    expect(applyParametersJson(editor, text)).toEqual({
      ok: true,
      warnings: [],
      changes: [
        { node: 'pulse', prop: 'density', value: 0.4 },
        { node: 'pulse', prop: 'glow', value: true },
        { node: 'pulse', prop: 'look', value: 'b' },
        { node: 'pulse', prop: 'objects', value: serializeListValue(two) },
      ],
    });
  });

  it('warns about unknown keys and takes a list as text too', () => {
    expect(applyParametersJson(editor, JSON.stringify({ nope: 1, objects: '[]' }))).toEqual({
      ok: true, warnings: ['Unknown parameter "nope" ignored'], changes: [{ node: 'pulse', prop: 'objects', value: '[]' }],
    });
  });

  it('refuses malformed JSON and values of the wrong type', () => {
    expect(failure('{"density":')).toMatch(/Not valid JSON/);
    expect(failure([])).toMatch(/JSON object/);
    expect(failure({ glow: true, density: 'high' })).toMatch(/number control/);
    expect(failure({ glow: 1 })).toMatch(/bool control/);
    expect(failure({ look: 'z' })).toMatch(/select control/);
    expect(failure({ objects: 3 })).toMatch(/JSON list/);
    expect(failure({ objects: [1] })).toMatch(/item 1/);
    const bare: EditorDeclaration = { id: 'bare', parameters: [{ id: 'glow', node: 'pulse', prop: 'glow' }] };
    expect(applyParametersJson(bare, '{"glow":1}', read).ok).toBe(false);
    expect(applyParametersJson(bare, '{"glow":false}', read).ok).toBe(true);
  });
});
