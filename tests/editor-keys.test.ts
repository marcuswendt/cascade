import { describe, expect, it } from 'vitest';
import { validateEditorKeys, type CascadeScene, type EditorDeclaration } from '../packages/contracts/src/index.js';
import {
  eventShortcutKey,
  findShortcut,
  groupsForObject,
  publishedChoices,
  publishedParameterGroups,
  publishedValues,
  shortcutChanges,
  themeStyle,
  visibleGroups,
} from '@/editor/publishedRows';
import { editorStorageFor, localEditorStorage, registerEditorStorage } from '@/editor/editorStorage';

const editor: EditorDeclaration = {
  id: 'demo',
  parameters: [
    { id: 'size', node: 'n', prop: 'size', min: 0, max: 10, group: 'Shape' },
    { id: 'on', node: 'n', prop: 'on', group: 'Shape' },
    { id: 'hue', node: 'n', prop: 'hue', group: 'Colour' },
  ],
  presets: [{ id: 'calm', label: 'Calm', values: { size: 2, hue: 0.5 } }],
  objects: [{ id: 'body', parameters: ['hue'] }, { id: 'all' }],
  shortcuts: [
    { key: 'Mod+ArrowUp', param: 'size', step: 4 },
    { key: 't', param: 'on', toggle: true },
    { key: 'r', param: 'hue', set: 0 },
    { key: '1', preset: 'calm' },
  ],
  theme: { accent: '#f50', background: '#000', font: 'DM Mono' },
};

const values: Record<string, unknown> = { size: 9, on: false, hue: 0.2 };
const graph = {
  getNode: (id: string) => id === 'n'
    ? { id, parameters: Object.entries(values).map(([name, value]) => ({ name, value })) }
    : null,
};
const press = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) =>
  eventShortcutKey({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

describe('Editor keys: shortcuts', () => {
  it('matches ⌘ and Ctrl alike and steps a number within the published range', () => {
    const shortcut = findShortcut(editor, press('ArrowUp', { metaKey: true }))!;
    expect(findShortcut(editor, press('ArrowUp', { ctrlKey: true }))).toBe(shortcut);
    expect(shortcutChanges(graph, editor, shortcut)).toEqual([{ node: 'n', prop: 'size', value: 10 }]);
  });

  it('toggles, sets, applies a preset, and ignores keys nobody bound', () => {
    expect(shortcutChanges(graph, editor, findShortcut(editor, press('t'))!)).toEqual([{ node: 'n', prop: 'on', value: true }]);
    expect(shortcutChanges(graph, editor, findShortcut(editor, press('R'))!)).toEqual([{ node: 'n', prop: 'hue', value: 0 }]);
    expect(shortcutChanges(graph, editor, findShortcut(editor, press('1'))!).map(change => change.prop)).toEqual(['size', 'hue']);
    expect(findShortcut(editor, press('q'))).toBeUndefined();
  });
});

describe('Editor keys: selects and contextual rows', () => {
  const choices = { choices: ['none', 'union', 'smooth-union'].map(value => ({ value, label: value })) };
  const live: Record<string, { value: unknown; options?: object }> = { look: { value: 'b' }, op: { value: 'none', options: choices }, k: { value: 0.1 } };
  const node = { getNode: () => ({ id: 'v', parameters: Object.entries(live).map(([name, entry]) => ({ name, ...entry })) }) };
  const cycling: EditorDeclaration = {
    id: 'cycle',
    parameters: [
      { id: 'look', node: 'v', prop: 'look', control: 'select', options: ['a', { value: 'b', label: 'Bee' }, 'c'], group: 'Look' },
      { id: 'op', node: 'v', prop: 'op', group: 'Shape' },
      { id: 'k', node: 'v', prop: 'k', group: 'Shape', visibleWhen: { param: 'op', in: ['smooth-union'] } },
    ],
    shortcuts: [
      { key: 'Mod+ArrowRight', param: 'look', cycle: 1 }, { key: 'Mod+ArrowLeft', param: 'look', cycle: -1 },
      { key: 'Mod+ArrowUp', param: 'op', cycle: -1 },
    ],
  };
  const cycle = (key: string) => shortcutChanges(node, cycling, findShortcut(cycling, press(key, { metaKey: true }))!)[0]?.value;

  it('cycles a select through the published options, else the prop choices, wrapping both ways', () => {
    expect([cycle('ArrowRight'), cycle('ArrowLeft'), cycle('ArrowUp')]).toEqual(['c', 'a', 'smooth-union']);
    live.look.value = 'c';
    expect(cycle('ArrowRight')).toBe('a');
    live.look.value = 'gone';
    expect([cycle('ArrowRight'), cycle('ArrowLeft')]).toEqual(['a', 'c']);
  });

  it('turns published options into select choices, bare values labelling themselves', () => {
    expect(publishedChoices(cycling.parameters![0])).toEqual([{ value: 'a', label: 'a' }, { value: 'b', label: 'Bee' }, { value: 'c', label: 'c' }]);
    expect(publishedChoices(cycling.parameters![1])).toBeUndefined();
  });

  it('hides rows whose visibleWhen fails at the current values and drops groups left empty', () => {
    const groups = publishedParameterGroups(cycling);
    const shown = () => visibleGroups(groups, publishedValues(node, cycling)).map(group => group.parameters.map(parameter => parameter.id));
    live.op.value = 'none';
    expect(shown()).toEqual([['look'], ['op']]);
    live.op.value = 'smooth-union';
    expect(shown()).toEqual([['look'], ['op', 'k']]);
    expect(visibleGroups(groups, { look: 'a' }).map(group => group.name)).toEqual(['Look', 'Shape']);
    expect(visibleGroups(publishedParameterGroups({ id: 'x', parameters: [cycling.parameters![2]] }), { op: 'none' })).toEqual([]);
  });
});

describe('Editor keys: objects and theme', () => {
  it('checks an object\'s visibleWhen against the published ids', () => {
    const codes = (visibleWhen: unknown) => validateEditorKeys({ ...editor, objects: [{ id: 'body', visibleWhen }] } as never)
      .map(issue => `${issue.severity} ${issue.code}`);
    expect(codes({ param: 'size', gt: 1 })).toEqual([]);
    expect(codes({ param: 'nope', gt: 1 })).toEqual(['warning editor/visible-when']);
    expect(codes({ param: 'size', gt: 'x' })).toEqual(['error editor/visible-when']);
  });

  it('narrows the panel to a picked object and shows everything otherwise', () => {
    const groups = publishedParameterGroups(editor);
    expect(groupsForObject(groups, editor.objects![0]).map(group => group.name)).toEqual(['Colour']);
    expect(groupsForObject(groups, editor.objects![1])).toEqual(groups);
    expect(groupsForObject(groups, undefined)).toEqual(groups);
  });

  it('turns the theme into panel-scoped custom properties', () => {
    const style = themeStyle(editor.theme);
    expect(style).toContain('--editor-accent: #f50');
    // Sliders, checkboxes and focus rings read Studio's own accent.
    expect(style).toMatch(/(^|; )--accent: #f50/);
    expect(themeStyle({ background: '#000' })).not.toContain('accent');
    expect(style).toContain('--bg-panel: #000');
    expect(style).toContain('font-family: DM Mono');
    expect(themeStyle(undefined)).toBe('');
  });
});

describe('Editor keys: storage', () => {
  const scene = (size: number): CascadeScene => ({ format: 'cascade.scene', version: 1, graph: { id: 'demo', version: 'x' }, values: { size } });
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  };

  it('keeps versions as a tree with lines, forks and labels', async () => {
    let tick = 0;
    const store = localEditorStorage('demo', memory(), () => new Date(Date.UTC(2026, 11, 15, 0, 0, tick++)));
    const first = await store.save(scene(1));
    const second = await store.save(scene(2), { parent: first.id, label: 'Bigger' });
    const fork = await store.fork(first.id, 'Try');
    expect(second).toMatchObject({ parent: first.id, line: 'main', label: 'Bigger' });
    expect(fork.parent).toBe(first.id);
    expect(fork.line).not.toBe('main');
    expect((await store.load(fork.id))!.scene.values).toEqual({ size: 1 });
    expect((await store.label(second.id, null)).label).toBeUndefined();
    expect((await store.list()).map(version => version.id)).toEqual([fork.id, second.id, first.id]);
    await expect(store.fork('missing')).rejects.toThrow('No saved version missing');
  });

  it('resolves the declared adapter by name and returns null for an unknown one', () => {
    const adapter = localEditorStorage('x', memory());
    registerEditorStorage('test-db', () => adapter);
    expect(editorStorageFor({ adapter: 'test-db' }, 'demo')).toBe(adapter);
    expect(editorStorageFor({ adapter: 'nobody' }, 'demo')).toBeNull();
    expect(editorStorageFor(undefined, 'demo')).toBeNull();
  });
});
