import { describe, expect, it } from 'vitest';
import type { CascadeScene, EditorStorageAdapter } from '../packages/contracts/src/index.js';
import { localEditorStorage } from '@/editor/editorStorage';

const scene: CascadeScene = { format: 'cascade.scene', version: 1, graph: { id: 'demo', version: 'x' }, values: {} };

function setup() {
  const data = new Map<string, string>();
  const memory = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  let tick = 0;
  /** A new adapter over the same store, as after a page reload. */
  const open = () => localEditorStorage('demo', memory, () => new Date(Date.UTC(2026, 11, 16, 0, 0, tick++)));
  return { store: open(), open };
}
const ids = async (store: EditorStorageAdapter) => (await store.list()).map(version => version.id);

describe('Saved versions: order', () => {
  it('moves a version, returns the new list and keeps it for the next session', async () => {
    const { store, open } = setup();
    const [a, b, c] = [await store.save(scene), await store.save(scene), await store.save(scene)].map(version => version.id);
    expect(await ids(store)).toEqual([c, b, a]);
    expect((await store.move!(a, 0)).map(version => version.id)).toEqual([a, c, b]);
    expect(await ids(open())).toEqual([a, c, b]);
    await store.move!(a, 99);
    expect(await ids(store)).toEqual([c, b, a]);
    await store.move!(a, -5);
    expect(await ids(store)).toEqual([a, c, b]);
    await expect(store.move!('missing', 0)).rejects.toThrow('No saved version missing');
  });

  it('lists versions saved after a move below the ordered ones, newest first', async () => {
    const { store } = setup();
    const a = (await store.save(scene)).id, b = (await store.save(scene)).id;
    await store.move!(a, 0);
    const c = (await store.save(scene)).id, d = (await store.save(scene)).id;
    expect(await ids(store)).toEqual([a, b, d, c]);
  });
});

describe('Saved versions: delete and rename', () => {
  it('gives the children of a deleted version its parent', async () => {
    const { store } = setup();
    const root = await store.save(scene);
    const middle = await store.save(scene, { parent: root.id });
    const leaf = await store.save(scene, { parent: middle.id });
    const fork = await store.fork(middle.id);
    await store.move!(middle.id, 0);
    await store.remove!(middle.id);
    expect(await ids(store)).toEqual([fork.id, leaf.id, root.id]);
    expect(await store.load(leaf.id)).toMatchObject({ parent: root.id, line: 'main' });
    expect(await store.load(fork.id)).toMatchObject({ parent: root.id, line: fork.line });
    await store.remove!(root.id);
    expect((await store.load(leaf.id))!.parent).toBeUndefined();
    await expect(store.remove!(root.id)).rejects.toThrow('No saved version');
  });

  it('leaves no line when its only version goes, and never gives a new fork a line in use', async () => {
    const { store } = setup();
    const root = await store.save(scene);
    const first = await store.fork(root.id), second = await store.fork(root.id);
    await store.remove!(first.id);
    expect((await store.list()).map(version => version.line)).toEqual([second.line, 'main']);
    const third = await store.fork(root.id);
    expect([second.line, 'main']).not.toContain(third.line);
  });

  it('renames, and null removes the name', async () => {
    const { store } = setup();
    const { id } = await store.save(scene, { label: 'One' });
    expect((await store.label(id, 'Two')).label).toBe('Two');
    expect((await store.label(id, null)).label).toBeUndefined();
    expect((await store.list())[0].label).toBeUndefined();
  });
});
