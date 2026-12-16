// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import EditorParamsPanel from '@/editor/panels/EditorParamsPanel.svelte';
import { setSharedContext } from '@/editor/dockview/renderer';
import { clearHistory } from '@/editor/stores/historyStore';
import { expressionEngine } from '@/engine/expressions/index';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { validateEditorKeys } from '../../packages/contracts/src/index';

/** One node with a bool, a number, three scale numbers and a few plain rows; `editor` is merged over the parameters. */
function setup(editor: Record<string, unknown>, parameters: Record<string, unknown>[]) {
  const graph = new Graph();
  const node = new Node('n', 'project.n', graph);
  graph.addElement(node);
  node.param('fog', true, { type: 'bool', label: 'Fog' });
  node.param('density', 0.5, { type: 'float', label: 'Density' });
  node.param('mode', 1, { type: 'float', label: 'Mode' });
  node.param('sx', 1, { type: 'float' });
  node.param('sy', 2, { type: 'float' });
  node.param('sz', 3, { type: 'float' });
  node.param('size', 4, { type: 'float', label: 'Size' });
  node.param('tint', 7, { type: 'float', label: 'Tint' });
  graph.editor = { id: 'e', ...editor, parameters } as never;
  expressionEngine.setGraph(graph);
  const history = { steps: 0 };
  setSharedContext({ graph, onRecordHistory: () => { history.steps += 1; } } as never);
  const view = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
  const row = (name: string) => view.getByText(name).closest('.parameter') as HTMLElement;
  const raw = (name: string) => node.rawParameterValue(name);
  const tabs = () => view.queryAllByRole('tab').map(tab => tab.textContent);
  return { graph, node, view, row, raw, tabs, history };
}

const plain = (id: string, extra: Record<string, unknown> = {}) => ({ id, node: 'n', prop: id, ...extra });

beforeEach(() => { clearHistory(); localStorage.clear(); });
afterEach(cleanup);

describe('editor.tabs', () => {
  const parameters = [
    plain('density', { label: 'Density', tab: 'Look' }),
    plain('mode', { label: 'Mode', group: 'Shape' }),
    plain('size', { label: 'Size', tab: 'Shape' }),
    plain('tint', { label: 'Tint' }),
  ];
  const editor = { tabs: ['Look', 'Shape'], folders: [{ group: 'Shape', tab: 'Shape' }] };

  it('draws a bar, switches between tabs, and puts untabbed rows under the first', async () => {
    const { view, tabs } = setup(editor, parameters);
    expect(tabs()).toEqual(['Look', 'Shape']);
    expect(view.queryByText('Density')).toBeTruthy();
    expect(view.queryByText('Tint')).toBeTruthy();
    expect(view.queryByText('Size')).toBeNull();
    expect(view.queryByText('Mode')).toBeNull();
    await fireEvent.click(view.getByRole('tab', { name: 'Shape' }));
    expect(view.getByRole('tab', { name: 'Shape' }).getAttribute('aria-selected')).toBe('true');
    expect(view.queryByText('Size')).toBeTruthy();
    expect(view.queryByText('Mode')).toBeTruthy();
    expect(view.queryByText('Density')).toBeNull();
    expect(view.queryByText('Tint')).toBeNull();
  });

  it('draws no bar, and the same rows, when no tab is declared', () => {
    const legacy = [plain('density', { label: 'Density' }), plain('mode', { label: 'Mode', group: 'Shape' }), plain('tint', { label: 'Tint' })];
    const { view, tabs } = setup({}, legacy);
    expect(tabs()).toEqual([]);
    expect(view.queryByRole('tablist')).toBeNull();
    for (const label of ['Density', 'Mode', 'Tint', 'Shape']) expect(view.queryByText(label)).toBeTruthy();
    const names = Array.from(view.container.querySelectorAll('.parameter')).map(el => el.textContent?.trim());
    expect(names).toHaveLength(3);
  });
});

describe('disabledWhen', () => {
  it('greys a row out and keeps it in view, not editable', async () => {
    const { view, row, raw } = setup({}, [
      plain('fog', { label: 'Fog' }),
      plain('density', { label: 'Density', disabledWhen: { param: 'fog', equals: false } }),
    ]);
    const wrapper = () => row('Density').closest('.published') as HTMLElement;
    expect(wrapper().classList.contains('disabled')).toBe(false);
    expect(wrapper().hasAttribute('aria-disabled')).toBe(false);
    await fireEvent.click(row('Fog').querySelector('input[type="checkbox"]')!);
    expect(raw('fog')).toBe(false);
    expect(view.queryByText('Density')).toBeTruthy();
    expect(wrapper().classList.contains('disabled')).toBe(true);
    expect(wrapper().getAttribute('aria-disabled')).toBe('true');
    expect(wrapper().hasAttribute('inert') || (wrapper() as any).inert === true).toBe(true);
  });

  it('reports a bad rule and an unknown parameter under editor/disabled-when', () => {
    const codes = (disabledWhen: unknown) => validateEditorKeys({
      id: 'e', parameters: [plain('a'), plain('b', { disabledWhen })],
    } as never).map(issue => issue.code);
    expect(codes({ param: 'a', equals: 1 })).toEqual([]);
    expect(codes({ param: 'nope', equals: 1 })).toContain('editor/disabled-when');
    expect(codes({ equals: 1 })).toContain('editor/disabled-when');
    const folder = validateEditorKeys({
      id: 'e', parameters: [plain('a', { group: 'G' })], folders: [{ group: 'G', disabledWhen: { param: 'nope', equals: 1 } }],
    } as never).map(issue => issue.code);
    expect(folder).toContain('editor/disabled-when');
  });
});

describe('folder switches', () => {
  const group = { group: 'Fog' };

  it('a bool switch loses its own row, greys the others, and each flip is one undo step', async () => {
    const { view, raw, history } = setup({ folders: [{ group: 'Fog', toggle: 'fog' }] }, [
      plain('fog', { label: 'Fog enabled', ...group }),
      plain('density', { label: 'Density', ...group }),
    ]);
    expect(view.queryByText('Fog enabled')).toBeNull();
    const toggle = () => view.getByRole('switch', { name: 'Fog on' }) as HTMLInputElement;
    const rowOf = () => view.getByText('Density').closest('.published') as HTMLElement;
    expect(toggle().checked).toBe(true);
    expect(rowOf().classList.contains('disabled')).toBe(false);
    await fireEvent.click(toggle());
    expect(raw('fog')).toBe(false);
    expect(history.steps).toBe(1);
    expect(toggle().checked).toBe(false);
    expect(rowOf().classList.contains('disabled')).toBe(true);
    await fireEvent.click(toggle());
    expect(raw('fog')).toBe(true);
    expect(history.steps).toBe(2);
    expect(rowOf().classList.contains('disabled')).toBe(false);
  });

  it('a number switch keeps its row, goes off to 0, and back on restores the old value', async () => {
    const { view, raw, history } = setup({ folders: [{ group: 'Fog', toggle: 'density' }] }, [
      plain('density', { label: 'Density', min: 0, max: 1, ...group }),
      plain('size', { label: 'Size', ...group }),
    ]);
    expect(view.queryByText('Density')).toBeTruthy();
    const toggle = () => view.getByRole('switch', { name: 'Fog on' }) as HTMLInputElement;
    expect(toggle().checked).toBe(true);
    await fireEvent.click(toggle());
    expect(raw('density')).toBe(0);
    expect(history.steps).toBe(1);
    expect((view.getByText('Size').closest('.published') as HTMLElement).classList.contains('disabled')).toBe(true);
    await fireEvent.click(toggle());
    expect(raw('density')).toBe(0.5);
    expect(history.steps).toBe(2);
  });
});

describe('X/Y/Z on one row', () => {
  const rows = [
    plain('sx', { label: 'Scale X', row: 'Scale' }),
    plain('sy', { label: 'Scale Y', row: 'Scale' }),
    plain('sz', { label: 'Scale Z', row: 'Scale' }),
  ];

  it('draws one line and each field writes its own parameter', async () => {
    const { view, raw } = setup({}, rows);
    expect(view.container.querySelectorAll('.parameter')).toHaveLength(0);
    expect(view.getByText('Scale')).toBeTruthy();
    const fields = () => Array.from(view.container.querySelectorAll('.line input.number-input')) as HTMLInputElement[];
    expect(fields().map(input => input.value)).toEqual(['1', '2', '3']);
    await fireEvent.input(fields()[1]!, { target: { value: '9' } });
    expect([raw('sx'), raw('sy'), raw('sz')]).toEqual([1, 9, 3]);
    await fireEvent.input(fields()[2]!, { target: { value: '5' } });
    expect([raw('sx'), raw('sy'), raw('sz')]).toEqual([1, 9, 5]);
  });

  it('falls back to ordinary rows when one member has an expression', () => {
    const { view, node } = (() => {
      const made = setup({}, rows);
      made.node.parm('sy')!.setExpression('1 + 1');
      made.view.unmount();
      return made;
    })();
    const next = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
    expect(next.container.querySelector('.line')).toBeNull();
    expect(next.container.querySelectorAll('.parameter')).toHaveLength(3);
    for (const label of ['Scale X', 'Scale Y', 'Scale Z']) expect(next.queryByText(label)).toBeTruthy();
    void view;
    void node;
  });
});
