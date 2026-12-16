// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { sharedContextStore } from '@/editor/dockview/renderer';
import { registerEditorStorage } from '@/editor/editorStorage';
import EditorParamsPanel from '@/editor/panels/EditorParamsPanel.svelte';
import { Graph } from '@/nodes/Graph';
import type { EditorStorageAdapter, EditorVersionInfo } from '../../packages/contracts/src/index.js';

/** The rows inside the real panel, over an adapter that keeps versions in memory. */
async function open(lacking: Partial<EditorStorageAdapter> = {}) {
  let saved: EditorVersionInfo[] = ['Ay', 'Bee', 'Cee'].map(label => ({ id: label, label, line: 'main', savedAt: '2026-12-16T00:00:00Z' }));
  const adapter = {
    list: vi.fn(async () => [...saved]),
    load: vi.fn(async () => null),
    save: vi.fn(),
    fork: vi.fn(),
    label: vi.fn(async (id: string, label: string | null) => {
      saved = saved.map(version => (version.id === id ? { ...version, label: label ?? undefined } : version));
      return saved.find(version => version.id === id)!;
    }),
    move: vi.fn(async (id: string, index: number) => {
      const version = saved.find(candidate => candidate.id === id)!;
      saved = saved.filter(candidate => candidate.id !== id);
      saved.splice(index, 0, version);
      return saved;
    }),
    remove: vi.fn(async (id: string) => { saved = saved.filter(version => version.id !== id); }),
    ...lacking,
  };
  registerEditorStorage('rows-test', () => adapter as EditorStorageAdapter);
  const graph = new Graph();
  graph.editor = { id: 'demo', storage: { adapter: 'rows-test' } } as never;
  sharedContextStore.set({ graph } as never);
  const view = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
  await view.findByRole('button', { name: 'Ay' });
  const button = (name: string) => view.getByRole('button', { name }) as HTMLButtonElement;
  const names = () => [...view.container.querySelectorAll('li button.name')].map(row => row.textContent);
  return { view, adapter, button, names };
}

describe('saved version rows', () => {
  it('moves a row once on Alt+ArrowDown and keeps it focused', async () => {
    const { adapter, button, names } = await open();
    await fireEvent.keyDown(button('Ay'), { key: 'ArrowDown', altKey: true });
    await waitFor(() => expect(names()).toEqual(['Bee', 'Ay', 'Cee']));
    expect(adapter.move).toHaveBeenCalledTimes(1);
    expect(adapter.move).toHaveBeenCalledWith('Ay', 1);
    await waitFor(() => expect(document.activeElement).toBe(button('Ay')));
    await fireEvent.keyDown(button('Bee'), { key: 'ArrowUp', altKey: true });
    expect(adapter.move).toHaveBeenCalledTimes(1);
  });

  it('moves a dragged row to where it is dropped', async () => {
    const { button, names } = await open();
    await fireEvent.dragStart(button('Cee').closest('li')!);
    await fireEvent.dragOver(button('Ay').closest('li')!);
    await fireEvent.drop(button('Ay').closest('li')!);
    await waitFor(() => expect(names()).toEqual(['Cee', 'Ay', 'Bee']));
  });

  it('renames on Enter, cancels on Escape, and a blank name removes it', async () => {
    const { view, adapter, button } = await open();
    const type = async (name: string, value: string, key: string) => {
      await fireEvent.click(button(`Rename ${name}`));
      const input = view.getByRole('textbox', { name: `Rename ${name}` });
      await fireEvent.input(input, { target: { value } });
      await fireEvent.keyDown(input, { key });
    };
    await type('Ay', 'Nope', 'Escape');
    expect(adapter.label).not.toHaveBeenCalled();
    await type('Ay', ' New ', 'Enter');
    await view.findByRole('button', { name: 'New' });
    await type('New', '', 'Enter');
    await waitFor(() => expect(adapter.label).toHaveBeenCalledTimes(2));
    expect(adapter.label).toHaveBeenNthCalledWith(1, 'Ay', 'New');
    expect(adapter.label).toHaveBeenNthCalledWith(2, 'Ay', null);
  });

  it('deletes on the second click only', async () => {
    const { adapter, button, names } = await open();
    await fireEvent.click(button('Delete Bee'));
    expect(adapter.remove).not.toHaveBeenCalled();
    await fireEvent.click(button('Confirm delete Bee'));
    await waitFor(() => expect(names()).toEqual(['Ay', 'Cee']));
    expect(adapter.remove).toHaveBeenCalledTimes(1);
  });

  it('shows why a change failed', async () => {
    const { view, button } = await open({ remove: async () => { throw new Error('Store is full'); } });
    await fireEvent.click(button('Delete Bee'));
    await fireEvent.click(button('Confirm delete Bee'));
    expect((await view.findByRole('alert')).textContent).toBe('Store is full');
  });

  it('disables what the adapter lacks', async () => {
    const { button, names } = await open({ move: undefined, remove: undefined });
    expect(button('Delete Ay').disabled).toBe(true);
    expect(button('Ay').closest('li')!.getAttribute('draggable')).toBe('false');
    await fireEvent.keyDown(button('Ay'), { key: 'ArrowDown', altKey: true });
    expect(names()).toEqual(['Ay', 'Bee', 'Cee']);
  });
});
