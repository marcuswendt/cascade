// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import EditorParamsPanel from '@/editor/panels/EditorParamsPanel.svelte';
import { setSharedContext } from '@/editor/dockview/renderer';
import { shortcutChanges } from '@/editor/publishedRows';
import { clearHistory, pastDocuments, recordSnapshotImmediate } from '@/editor/stores/historyStore';
import { expressionEngine } from '@/engine/expressions/index';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { validateEditorKeys } from '../../packages/contracts/src/index';

const choices = ['a', 'b', 'c'].map(value => ({ value, label: value }));

function setup() {
  const graph = new Graph();
  const node = new Node('n', 'project.n', graph);
  graph.addElement(node);
  node.param('radius', 5, { type: 'float', label: 'Radius' });
  node.param('inner', -1, { type: 'float' });
  node.param('look', 'b', { type: 'string', choices });
  node.param('edge', '', { type: 'string', choices });
  node.param('detail', 1, { type: 'float' });
  graph.editor = {
    id: 'e',
    parameters: [
      { id: 'radius', node: 'n', prop: 'radius' },
      { id: 'inner', node: 'n', prop: 'inner', label: 'Inner', min: 0, max: 10, inherits: { param: 'radius', blank: -1 } },
      { id: 'look', node: 'n', prop: 'look', label: 'Look' },
      { id: 'edge', node: 'n', prop: 'edge', label: 'Edge', inherits: 'look' },
      { id: 'detail', node: 'n', prop: 'detail', label: 'Detail', visibleWhen: { param: 'inner', gt: 4 } },
    ],
  } as never;
  expressionEngine.setGraph(graph);
  /** Stored values at each undo step, oldest first: what that undo goes back to. */
  const recorded: Record<string, unknown>[] = [];
  const steps = (name: string) => recorded.map(values => values[name]);
  setSharedContext({ graph, onRecordHistory: () => {
    recorded.push({ inner: node.rawParameterValue('inner'), edge: node.rawParameterValue('edge') });
    recordSnapshotImmediate(graph, null, null);
  } } as never);
  const view = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
  const row = (name: string) => view.getByText(name).closest('.parameter') as HTMLElement;
  const field = () => row('Inner').querySelector('input[type="text"]') as HTMLInputElement;
  const raw = (name: string) => node.rawParameterValue(name);
  const revert = () => view.queryByRole('button', { name: 'Revert Inner to inherit Radius' });
  return { graph, node, view, row, field, raw, revert, steps };
}

beforeEach(() => clearHistory());

describe('inherit rows in the Editor panel', () => {
  it('draws a blank row dimmed at the inherited value, and follows its source live', async () => {
    const { row, field, raw, revert, view } = setup();
    expect(row('Inner').classList.contains('inheriting')).toBe(true);
    expect(row('Inner').textContent).toContain('inherits Radius');
    expect(field().value).toBe('5');
    expect(revert()).toBeNull();
    expect(view.queryByText('Detail')).toBeTruthy();
    await fireEvent.input(row('Radius').querySelector('input')!, { target: { value: '3' } });
    expect(field().value).toBe('3');
    expect(view.queryByText('Detail')).toBeNull();
    expect(raw('inner')).toBe(-1);
  });

  it('writes nothing when the field is only passed through, or a half-typed edit is cancelled', async () => {
    const { field, raw } = setup();
    await fireEvent.focus(field());
    await fireEvent.blur(field());
    await fireEvent.focus(field());
    await fireEvent.input(field(), { target: { value: '-' } });
    await fireEvent.keyDown(field(), { key: 'Escape' });
    await fireEvent.blur(field());
    expect(raw('inner')).toBe(-1);
    expect(pastDocuments()).toHaveLength(0);
  });

  it('nudges from the inherited value, and reverts past the published range; one undo step each', async () => {
    const { row, field, raw, revert, steps } = setup();
    await fireEvent.focus(field());
    await fireEvent.keyDown(field(), { key: 'ArrowUp' });
    expect(raw('inner')).toBeCloseTo(5.01);
    await fireEvent.input(field(), { target: { value: '7' } });
    expect(raw('inner')).toBe(7);
    expect(row('Inner').classList.contains('inheriting')).toBe(false);
    await fireEvent.blur(field());
    await fireEvent.click(revert()!);
    expect(raw('inner')).toBe(-1);
    expect(field().value).toBe('5');
    expect(revert()).toBeNull();
    await fireEvent.input(field(), { target: { value: '8' } });
    expect(steps('inner')).toEqual([-1, 7, -1]);
  });

  it('shows the inherited option, and a pick and its revert are one step each', async () => {
    const { row, raw, view, steps } = setup();
    const select = () => row('Edge').querySelector('select') as HTMLSelectElement;
    expect(select().value).toBe('b');
    await fireEvent.change(select(), { target: { value: 'c' } });
    expect(raw('edge')).toBe('c');
    await fireEvent.change(select(), { target: { value: 'a' } });
    await fireEvent.click(view.getByRole('button', { name: 'Revert Edge to inherit Look' }));
    expect(raw('edge')).toBe('');
    expect(select().value).toBe('b');
    expect(steps('edge')).toEqual(['', 'c', 'a']);
  });

  it('keys the inherited value, not the sentinel, and a keyed row is not blank', async () => {
    const { node, row } = setup();
    await fireEvent.click(row('Inner'), { altKey: true });
    expect(node.parm('inner')!.keys()[0].value).toBe(5);
    expect(row('Inner').classList.contains('inheriting')).toBe(false);
  });

  it('does not treat an expression that comes to the sentinel as blank', async () => {
    const { node, row, revert } = setup();
    node.parm('inner')!.setExpression('0 - 1');
    await waitFor(() => expect(row('Inner').classList.contains('inheriting')).toBe(false), { timeout: 2000 });
    expect(revert()).toBeNull();
  });

  it('starts step, cycle and toggle shortcuts from the inherited value', () => {
    const { graph, node } = setup();
    const change = (shortcut: object) => shortcutChanges(graph, graph.editor as never, { key: 'x', ...shortcut } as never)[0]?.value;
    expect(change({ param: 'inner', step: 2 })).toBe(7);
    expect(change({ param: 'edge', cycle: 1 })).toBe('c');
    node.setParameter('inner', 1);
    expect(change({ param: 'inner', step: 2 })).toBe(3);
    const parameters = [{ name: 'on', value: true }, { name: 'sub', value: null }];
    const editor = { id: 'e', parameters: [{ id: 'on', node: 'n', prop: 'on' }, { id: 'sub', node: 'n', prop: 'sub', inherits: 'on' }] };
    expect(shortcutChanges({ getNode: id => ({ id, parameters }) }, editor, { key: 'x', param: 'sub', toggle: true })[0].value).toBe(false);
  });

  it('draws a number held as text with a number field, and writes it back as text', async () => {
    const { graph, node, view } = setup();
    node.param('own', '', { type: 'string' });
    (graph.editor as any).parameters.push({ id: 'own', node: 'n', prop: 'own', label: 'Own', control: 'number', min: 0, max: 10, inherits: { param: 'radius', blank: '' } });
    view.unmount();
    const next = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
    const input = () => next.getByText('Own').closest('.parameter')!.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input().value).toBe('5');
    await fireEvent.focus(input());
    await fireEvent.input(input(), { target: { value: '7' } });
    expect(node.rawParameterValue('own')).toBe('7');
    expect(input().value).toBe('7');
    await fireEvent.blur(input());
    await fireEvent.click(next.getByRole('button', { name: 'Revert Own to inherit Radius' }));
    expect(node.rawParameterValue('own')).toBe('');
    expect(input().value).toBe('5');
  });

  it('warns about a missing blank only when the declaration says it is a number', () => {
    const warned = (control?: string) => validateEditorKeys({
      id: 'e', parameters: [{ id: 'a', node: 'n', prop: 'a' }, { id: 'b', node: 'n', prop: 'b', inherits: 'a', control }],
    } as never).map(issue => issue.code);
    for (const control of ['number', 'slider', 'int', 'seed']) expect(warned(control)).toEqual(['editor/inherits-blank']);
    expect(warned()).toEqual([]);
  });
});
