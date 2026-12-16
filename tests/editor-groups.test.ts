import { describe, expect, it } from 'vitest';
import { choiceGroups, panelEntries } from '@/editor/editorGroups';
import { coerceValue } from '../packages/runtime/src/editor/index';
import { runtimeValue } from '../packages/runtime/src/runtimeValues';

const row = (id: string, subgroup?: string) => ({ published: { id, node: 'n', prop: id, subgroup } });
const groups = [{ name: 'Light', rows: [row('fog', 'Fog'), row('key')] }, { name: '', rows: [row('loose')] }];
const shown = (state: Record<string, boolean>, collapsed?: string[]) =>
  panelEntries(groups, state, collapsed).map(entry => (entry.kind === 'row' ? entry.row.published.id : entry.kind === 'heading' ? `${entry.key} ${entry.count} ${entry.open}` : `line ${entry.name}`));

describe('Editor panel groups', () => {
  it('draws headings with counts, and none for ungrouped rows', () => {
    expect(shown({})).toEqual(['Light 2 true', 'key', 'Light/Fog 1 true', 'fog', 'loose']);
  });
  it('starts from collapsed until someone toggles', () => {
    expect(shown({}, ['Light/Fog'])).toEqual(['Light 2 true', 'key', 'Light/Fog 1 false', 'loose']);
    expect(shown({}, ['Light'])).toEqual(['Light 2 false', 'loose']);
    expect(shown({ Light: true }, ['Light'])).toContain('key');
  });
  it('groups choices at their first use and keeps the rest outside', () => {
    const choices = [{ v: 1 }, { v: 2, group: 'A' }, { v: 3 }, { v: 4, group: 'A' }];
    expect(choiceGroups(choices).map(item => [item.group, item.choices.map(c => c.v)])).toEqual([['', [1]], ['A', [2, 4]], ['', [3]]]);
  });
});

describe('blanks', () => {
  it('lets a declared sentinel through a scene; null cannot cook on a typed prop', () => {
    const sentinel = { id: 'b', node: 'n', prop: 'b', control: 'select', options: ['x'], inherits: { param: 'a', blank: 'auto' } } as const;
    expect(coerceValue(sentinel, 'auto')).toEqual({ value: 'auto' });
    expect(coerceValue({ ...sentinel, control: 'slider' }, null).warning).toMatch(/expected a number/);
    for (const type of ['float', 'int', 'string', 'bool']) expect(() => runtimeValue(null, type, false, 'n.b')).toThrow(/got null/);
    expect(runtimeValue(-1, 'float', false, 'n.b')).toBe(-1);
  });
  it('checks a number held as text as a number and keeps it text; empty text is its blank', () => {
    const row = { id: 'b', node: 'n', prop: 'b', control: 'slider', inherits: { param: 'a', blank: '' } } as const;
    expect([2, '2', ''].map(value => coerceValue(row, value, '1').value)).toEqual(['2', '2', '']);
    expect(coerceValue(row, 'wide', '1').warning).toMatch(/expected a number/);
    expect(coerceValue({ ...row, inherits: undefined }, '', '1').warning).toMatch(/expected a number/);
    expect(coerceValue(row, 2, 1)).toEqual({ value: 2 });
  });
});
