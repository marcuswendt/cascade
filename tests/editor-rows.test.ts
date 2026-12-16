import { describe, expect, it } from 'vitest';
import { effectiveValues, inheritanceOf, isBlank, listCounts, ruleHolds, validateEditorKeys, type VisibleRule } from '../packages/contracts/src/index';

const holds = (rule: unknown, values: Record<string, unknown>) => ruleHolds(rule as VisibleRule, values);
const issues = (parameters: object[], extra: object = {}) =>
  validateEditorKeys({ id: 'e', parameters: parameters.map((p) => ({ node: 'n', prop: 'p', ...p })), ...extra } as never);
const codes = (parameters: object[], extra?: object) => issues(parameters, extra).map((item) => [item.severity, item.code]);

describe('visibleWhen', () => {
  it('reads the old forms as before: one condition, an all-of list, equals, in, not', () => {
    expect(holds(undefined, {})).toBe(true);
    expect(holds({ param: 'a', equals: 1 }, { a: 1 })).toBe(true);
    expect(holds({ param: 'a', equals: 1 }, { a: '1' })).toBe(false);
    expect(holds({ param: 'a', in: ['x', 'y'] }, { a: 'y' })).toBe(true);
    expect(holds({ param: 'a', in: ['x', 'y'] }, {})).toBe(false);
    expect(holds({ param: 'a', not: ['x'] }, { a: 'x' })).toBe(false);
    const both = [{ param: 'a', equals: 1 }, { param: 'b', equals: true }];
    expect([holds(both, { a: 1, b: true }), holds(both, { a: 1, b: false }), holds([], {})]).toEqual([true, false, true]);
  });

  it('needs one entry of an any group, where a list entry must hold in full', () => {
    const rule = { any: [{ param: 'a', equals: 1 }, [{ param: 'b', gt: 2 }, { param: 'c', equals: 'x' }]] };
    expect(holds(rule, { a: 1 })).toBe(true);
    expect(holds(rule, { a: 0, b: 3, c: 'x' })).toBe(true);
    expect(holds(rule, { a: 0, b: 3, c: 'y' })).toBe(false);
    expect(holds([rule, { param: 'd', equals: 1 }], { a: 1, d: 0 })).toBe(false);
  });

  it('compares numbers, and fails on anything else', () => {
    const at = (key: string) => [1, 2, 3].map((a) => holds({ param: 'a', [key]: 2 }, { a }));
    expect(at('gt')).toEqual([false, false, true]);
    expect(at('gte')).toEqual([false, true, true]);
    expect(at('lt')).toEqual([true, false, false]);
    expect(at('lte')).toEqual([true, true, false]);
    expect(at('ne')).toEqual([true, false, true]);
    expect(holds({ param: 'a', gt: 0, lt: 1 }, { a: 2 })).toBe(false);
    for (const a of ['3', null, undefined, true, NaN, [3]]) expect(holds({ param: 'a', gt: 0 }, { a })).toBe(false);
  });

  it('reports malformed rules, and neither checking nor evaluating one throws', () => {
    for (const rule of ['a', 5, [null], [['a']], { any: 'a' }, { any: [] }, { any: [null] }, { any: [[]] }, { any: [{ param: 'a', equals: 1 }], param: 'a' },
      { equals: 1 }, { param: 'a', equal: 1 }, { param: 'a', in: 'x' }, { param: 'a', not: 1 }, { param: 'a', gt: '2' }]) {
      expect(codes([{ id: 'a' }, { id: 'b', visibleWhen: rule }]), JSON.stringify(rule)).toContainEqual(['error', 'editor/visible-when']);
      expect(() => holds(rule, { a: 1 })).not.toThrow();
    }
    expect(codes([{ id: 'b', visibleWhen: { any: [[{ param: 'gone', gt: 1 }]] } }])).toEqual([['warning', 'editor/visible-when']]);
    expect(codes([{ id: 'a' }, { id: 'b', visibleWhen: { any: [{ param: 'a', gt: 1 }] } }])).toEqual([]);
  });

  it('can ask how many items a list holds', () => {
    const list = { id: 'objects', node: 'n', prop: 'objects', label: 'Objects', fields: [{ key: 'x', control: 'number' }] };
    const counts = (value: unknown) => listCounts([list] as never, () => value);
    expect(['[1,2]', [1], '', 'nonsense', undefined, '{}'].map(value => counts(value).objects)).toEqual([2, 1, 0, 0, 0, 0]);
    expect(holds({ param: 'objects', equals: 0 }, counts('[]'))).toBe(true);
    const row = [{ id: 'b', visibleWhen: { param: 'objects', gt: 0 } }];
    expect(codes(row, { lists: [list] })).toEqual([]);
    expect(codes(row)).toEqual([['warning', 'editor/visible-when']]);
  });
});

describe('inherits', () => {
  const chain = [{ id: 'a' }, { id: 'b', inherits: 'a' }, { id: 'c', inherits: { param: 'b', blank: -1 } }];

  it('follows a chain of blanks to the first value set', () => {
    expect(inheritanceOf(chain[2] as never)).toEqual({ param: 'b', blank: -1 });
    expect(effectiveValues(chain as never, { a: 5, b: null, c: -1 })).toEqual({ a: 5, b: 5, c: 5 });
    expect(effectiveValues(chain as never, { a: 5, b: 7, c: -1 })).toEqual({ a: 5, b: 7, c: 7 });
    expect(effectiveValues(chain as never, { a: 5, c: 0 })).toEqual({ a: 5, b: 5, c: 0 });
    expect([null, '', undefined, -1, 0, false].map((value) => isBlank({ param: 'b', blank: -1 }, value))).toEqual([true, true, true, true, false, false]);
    expect(isBlank({ param: 'b', blank: [0, 0] }, [0, 0])).toBe(true);
  });

  it('stops on a cycle and reports it on its members only', () => {
    const cycle = [{ id: 'a', inherits: 'b' }, { id: 'b', inherits: 'a' }, { id: 'c', inherits: 'a' }];
    expect(effectiveValues(cycle as never, { a: null, b: null, c: null })).toEqual({ a: null, b: null, c: null });
    expect(issues(cycle).map((item) => item.message.split(' ')[1])).toEqual(['a', 'b']);
    expect(codes([{ id: 'a', inherits: 'a' }])).toEqual([['error', 'editor/inherits-cycle']]);
  });

  it('refuses a malformed or unknown source, and warns when a number has no blank it can hold', () => {
    for (const inherits of ['', null, 5, {}, ['a'], 'gone']) expect(codes([{ id: 'a' }, { id: 'b', inherits }])).toEqual([['error', 'editor/inherits']]);
    expect(codes([{ id: 'a' }, { id: 'b', inherits: 'a', control: 'slider' }])).toEqual([['warning', 'editor/inherits-blank']]);
    expect(codes([{ id: 'a' }, { id: 'b', inherits: { param: 'a', blank: -1 }, control: 'slider' }, { id: 'c', inherits: 'a', control: 'text' }])).toEqual([]);
  });
});

describe('groups', () => {
  it('checks option groups, subgroups and collapsed names', () => {
    expect(codes([{ id: 'a', options: ['x', { value: 'y', label: 'Y', group: 'G' }] }])).toEqual([]);
    expect(codes([{ id: 'a', options: [{ value: 'y', label: 'Y', group: 1 }] }])).toEqual([['error', 'editor/option-group']]);
    expect(() => codes([{ id: 'a', options: 5 }])).not.toThrow();
    expect(codes([{ id: 'a', group: 'G', subgroup: 2 }])).toEqual([['error', 'editor/subgroup']]);
    expect(codes([{ id: 'a', subgroup: 'S' }])).toEqual([['warning', 'editor/subgroup']]);
    const fog = [{ id: 'a', group: 'Light', subgroup: 'Fog' }, { id: 'b' }];
    expect(codes(fog, { collapsed: ['Light', 'Light/Fog'] })).toEqual([]);
    for (const name of ['Fog', 'Light/', '']) expect(codes(fog, { collapsed: [name] })).toEqual([['warning', 'editor/collapsed']]);
    for (const collapsed of ['Light', [1], null]) expect(codes(fog, { collapsed })).toEqual([['error', 'editor/collapsed']]);
  });
});
