import { describe, expect, it } from 'vitest';
import { validateEditorKeys, type EditorDeclaration, type EditorList } from '../packages/contracts/src/index.js';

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
});
