// @vitest-environment jsdom
import { fireEvent, render, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedContextStore } from '@/editor/dockview/renderer';
import EditorParamsPanel from '@/editor/panels/EditorParamsPanel.svelte';
import { editorSelection } from '@/editor/stores/editorSelection';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import type { EditorDeclaration } from '../../packages/contracts/src/index.js';

const editor: EditorDeclaration = {
  id: 'demo',
  parameters: [{ id: 'density', node: 'pulse', prop: 'density', label: 'Density', control: 'number', min: 0, max: 1, group: 'Look', subgroup: 'Fog' }],
  presets: [{ id: 'calm', label: 'Calm', values: { density: 0.1 } }],
  shortcuts: [{ key: 'x', param: 'objects', field: 'shape', cycle: 1 }],
  lists: [{
    id: 'objects', label: 'Objects', node: 'pulse', prop: 'objects', labelField: 'name', showField: 'on', min: 1, max: 3,
    fields: [
      { key: 'name', control: 'text', default: 'Object' },
      { key: 'on', control: 'toggle', default: true },
      { key: 'shape', label: 'Shape', control: 'select', options: ['sphere', 'box'] },
      { key: 'radius', label: 'Radius', control: 'number', min: 0, max: 2, default: 0.5, visibleWhen: { param: 'shape', equals: 'sphere' } },
      { key: 'tint', label: 'Tint', control: 'color', default: '#ff0000' },
      { key: 'at', label: 'At', control: 'vector', min: -1, max: 1 },
    ],
    fixed: [{ id: 'ground', label: 'Ground', parameters: ['density'], visibleWhen: { param: 'density', lt: 0.95 } }],
  }],
};
const two = [{ id: 'a', name: 'Ay', shape: 'sphere', radius: 1 }, { id: 'b', name: 'Bee', shape: 'box' }];

function open(value: unknown = two) {
  const graph = new Graph();
  const node = new Node('pulse', 'project.pulse', graph);
  graph.addElement(node);
  node.param('density', 0.5, { type: 'float', min: 0, max: 1 });
  node.param('objects', typeof value === 'string' ? value : JSON.stringify(value), { type: 'string' });
  graph.editor = editor as never;
  const history = vi.fn();
  sharedContextStore.set({ graph, onRecordHistory: history } as never);
  const view = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
  const raw = () => node.parameters.find(parameter => parameter.name === 'objects')!.value as string;
  const click = (name: string) => fireEvent.click(view.getByRole('button', { name }));
  return { view, node, history, raw, click, items: () => JSON.parse(raw()), names: () => JSON.parse(raw()).map((item: any) => item.name) };
}

describe('list item pane', () => {
  it('shows the visible fields and writes a slider drag as one step', async () => {
    const { view, click, history, items } = open();
    await click('Ay');
    const pane = within(view.getByRole('region', { name: 'Selected item' }));
    const slider = pane.getByRole('slider');
    await fireEvent.input(slider, { target: { value: '1.2' } });
    await fireEvent.input(slider, { target: { value: '1.6' } });
    expect(items()[0].radius).toBe(1.6);
    expect(history).toHaveBeenCalledTimes(1);
    await fireEvent.mouseUp(window);
    await fireEvent.input(slider, { target: { value: '0.2' } });
    expect(history).toHaveBeenCalledTimes(2);
    await click('Bee');
    expect(within(view.getByRole('region', { name: 'Selected item' })).queryByRole('slider')).toBeNull();
  });

  it('records again after an undo lands in the middle of a gesture', async () => {
    const { view, node, click, history, raw } = open();
    await click('Ay');
    const before = raw(), slider = within(view.getByRole('region', { name: 'Selected item' })).getByRole('slider');
    await fireEvent.input(slider, { target: { value: '1.2' } });
    node.setParameter('objects', before);
    await fireEvent.input(slider, { target: { value: '1.3' } });
    expect(history).toHaveBeenCalledTimes(2);
  });

  it('writes a select, a colour as hex and a vector, and resets a field', async () => {
    const { view, click, history, items } = open();
    await click('Ay');
    await fireEvent.change(view.getByLabelText('Shape'), { target: { value: 'box' } });
    expect(items()[0].shape).toBe('box');
    expect(history).toHaveBeenCalledTimes(1);
    await fireEvent.input(view.getByLabelText('Color'), { target: { value: '#00ff00' } });
    expect(items()[0].tint).toBe('#00ff00');
    await fireEvent.change(view.getByLabelText('Y'), { target: { value: '0.5' } });
    expect(items()[0].at).toEqual([0, 0.5, 0]);
    expect(history).toHaveBeenCalledTimes(3);
    await click('Reset Tint');
    expect(items()[0].tint).toBe('#ff0000');
    expect(history).toHaveBeenCalledTimes(4);
  });

  it('shows a fixed entry as its published parameters', async () => {
    const { view, node, click, history } = open();
    await click('Ground');
    expect(selectedId()).toBe('fixed:ground');
    await fireEvent.input(within(view.getByRole('region', { name: 'Ground' })).getByRole('slider'), { target: { value: '0.9' } });
    expect(node.parameters.find(parameter => parameter.name === 'density')!.value).toBe(0.9);
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('shows the error in place of the fields when the text breaks', async () => {
    editorSelection.set({ nodeId: 'pulse', prop: 'objects', itemId: 'a' });
    const { view, raw } = open('[{');
    expect(view.getAllByRole('alert')).toHaveLength(2);
    expect(raw()).toBe('[{');
  });
});

describe('Scene and the picked entry', () => {
  const sliders = (view: ReturnType<typeof open>['view']) => view.getAllByRole('slider').length;

  it('hides the scene groups while an entry is picked, and Scene or Esc brings them back', async () => {
    const { view, click } = open();
    expect(sliders(view)).toBe(1);
    expect(view.getByRole('button', { name: 'Scene' }).getAttribute('aria-pressed')).toBe('true');
    await click('Bee');
    expect(view.queryByRole('slider')).toBeNull();
    await click('Scene');
    expect([selectedId(), sliders(view)]).toEqual([null, 1]);
    await click('Ay');
    await fireEvent.keyDown(view.getByLabelText('Shape'), { key: 'Escape' });
    expect(selectedId()).toBe('a');
    await fireEvent.keyDown(view.getByRole('slider'), { key: 'Escape' });
    expect(selectedId()).toBeNull();
  });

  it('keeps group and subgroup headings in a fixed entry, and draws its rows compact', async () => {
    const { view, click } = open();
    await click('Ground');
    const pane = within(view.getByRole('region', { name: 'Ground' }));
    expect(pane.getAllByRole('heading').map(heading => heading.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Ground', '▾ Look 1', '▾ Fog 1']);
    expect(pane.getByRole('slider').closest('.parameter')!.classList.contains('compact')).toBe(true);
  });

  it('goes back to Scene when a rule hides the picked entry, or the item is deleted elsewhere', async () => {
    const { view, node, click } = open();
    await click('Ground');
    await fireEvent.input(view.getByRole('slider'), { target: { value: '1' } });
    await tick();
    expect(selectedId()).toBeNull();
    expect(view.queryByRole('button', { name: 'Ground' })).toBeNull();
    await click('Ay');
    node.setParameter('objects', '[]');
    await vi.waitFor(() => expect(selectedId()).toBeNull());
  });
});

describe('shortcuts, presets and JSON', () => {
  const density = (node: Node) => node.parameters.find(parameter => parameter.name === 'density')!.value;

  it('cycles the selected item\'s field from a shortcut', async () => {
    const { click, history, items } = open();
    await fireEvent.keyDown(document.body, { key: 'x' });
    expect(history).not.toHaveBeenCalled();
    await click('Bee');
    await fireEvent.keyDown(document.body, { key: 'x' });
    expect(items().map((item: any) => item.shape)).toEqual(['sphere', 'sphere']);
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('asks before a preset touches items, then keeps or replaces them in one step', async () => {
    const { node, click, history, raw, names } = open();
    await click('Calm');
    expect(history).not.toHaveBeenCalled();
    expect(density(node)).toBe(0.5);
    await click('Keep');
    expect(density(node)).toBe(0.1);
    expect(names()).toEqual(['Ay', 'Bee']);
    expect(history).toHaveBeenCalledTimes(1);
    await click('Calm');
    await click('Replace');
    expect(raw()).toBe('[]');
    expect(history).toHaveBeenCalledTimes(2);
  });

  it('applies pasted JSON as one step, and changes nothing on an error', async () => {
    const { view, node, click, history, raw, names } = open();
    const paste = (text: string) => fireEvent.input(view.getByLabelText('Parameters JSON'), { target: { value: text } });
    const before = raw();
    await paste('{"density":0.2,"objects":"[{"}');
    await click('Apply JSON');
    expect(view.getByRole('alert').textContent).toContain('Objects:');
    expect([density(node), raw(), history.mock.calls.length]).toEqual([0.5, before, 0]);
    await paste('{"density":0.2,"objects":[{"id":"n","name":"New"}],"other":1}');
    await click('Apply JSON');
    expect([density(node), names(), history.mock.calls.length]).toEqual([0.2, ['New'], 1]);
    expect(view.getByText('Unknown parameter "other" ignored')).toBeTruthy();
  });

  it('shows the copied text when there is no clipboard', async () => {
    const { view, click } = open();
    await click('Copy parameters');
    const box = await view.findByLabelText('Copied parameters') as HTMLTextAreaElement;
    expect(JSON.parse(box.value)).toEqual({ density: 0.5, objects: two });
  });
});

const selectedId = () => get(editorSelection)?.itemId ?? null;

beforeEach(() => editorSelection.set(null));

describe('list outliner', () => {
  it('adds, duplicates and deletes with one history entry each, and moves the selection', async () => {
    const { click, history, items, names } = open([two[0]]);
    await click('Add');
    expect(history).toHaveBeenCalledTimes(1);
    expect(selectedId()).toBe(items()[1].id);
    await click('Ay');
    await click('Duplicate');
    expect(history).toHaveBeenCalledTimes(2);
    expect(names()).toEqual(['Ay', 'Ay', 'Object']);
    expect(selectedId()).toBe(items()[1].id);
    await click('Delete');
    expect(history).toHaveBeenCalledTimes(3);
    expect(names()).toEqual(['Ay', 'Object']);
    expect(selectedId()).toBe(items()[1].id);
  });

  it('disables Add at max and Delete at min', async () => {
    const one = open([two[0]]);
    await one.click('Ay');
    expect((one.view.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true);
    one.view.unmount();
    const { view } = open([...two, { id: 'c' }]);
    expect((view.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves with Alt+ArrowDown, keeping selection and focus on the item', async () => {
    const { view, click, history, names } = open();
    await click('Ay');
    await fireEvent.keyDown(view.getByRole('button', { name: 'Ay' }), { key: 'ArrowDown', altKey: true });
    await tick();
    expect(names()).toEqual(['Bee', 'Ay']);
    expect(history).toHaveBeenCalledTimes(1);
    expect(selectedId()).toBe('a');
    expect(document.activeElement?.textContent).toBe('Ay');
    expect(view.getByText('Ay moved to 2 of 2')).toBeTruthy();
    await fireEvent.keyDown(view.getByRole('button', { name: 'Ay' }), { key: 'ArrowDown', altKey: true });
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('moves by drag and drop', async () => {
    const { view, history, names } = open();
    const row = (name: string) => view.getByRole('button', { name }).closest('li')!;
    await fireEvent.dragStart(row('Bee'));
    await fireEvent.dragOver(row('Ay'));
    await fireEvent.drop(row('Ay'));
    expect(names()).toEqual(['Bee', 'Ay']);
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('renames on Enter, not on Escape, and toggles show', async () => {
    const { view, click, history, names, items } = open();
    await click('Ay');
    await click('Rename');
    await fireEvent.input(view.getByLabelText('Rename Ay'), { target: { value: 'No' } });
    await fireEvent.keyDown(view.getByLabelText('Rename Ay'), { key: 'Escape' });
    expect(history).not.toHaveBeenCalled();
    await click('Rename');
    await fireEvent.input(view.getByLabelText('Rename Ay'), { target: { value: 'Yes' } });
    await fireEvent.keyDown(view.getByLabelText('Rename Ay'), { key: 'Enter' });
    expect(names()).toEqual(['Yes', 'Bee']);
    expect(history).toHaveBeenCalledTimes(1);
    await fireEvent.click(view.getByLabelText('Show Yes'));
    expect(items()[0].on).toBe(false);
    expect(history).toHaveBeenCalledTimes(2);
  });

  it('shows malformed JSON without writing, and writes only a valid fix', async () => {
    const { view, click, history, raw } = open('[{');
    expect(view.getByRole('alert').textContent).toContain('Objects:');
    await click('Fix');
    const box = view.getByLabelText('Objects JSON') as HTMLTextAreaElement;
    expect(box.value).toBe('[{');
    await click('Apply');
    expect(raw()).toBe('[{');
    expect(history).not.toHaveBeenCalled();
    await fireEvent.input(box, { target: { value: '[{"id":"z"}]' } });
    await click('Apply');
    expect(raw()).toBe('[{"id":"z"}]');
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('resets malformed JSON to an empty list in one step', async () => {
    const { click, history, raw } = open('nope');
    await click('Reset to empty');
    expect(raw()).toBe('[]');
    expect(history).toHaveBeenCalledTimes(1);
  });
});
