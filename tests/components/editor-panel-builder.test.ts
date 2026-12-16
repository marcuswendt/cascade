// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import EditorParamsPanel from '@/editor/panels/EditorParamsPanel.svelte';
import { setSharedContext } from '@/editor/dockview/renderer';
import { dropEdit } from '@/editor/panelBuilder';
import { clearHistory } from '@/editor/stores/historyStore';
import { expressionEngine } from '@/engine/expressions/index';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { validateEditorKeys } from '../../packages/contracts/src/index';
import { plain, PROPS, ROUND_TRIP } from './panelBuilderFixture';

/** One node `shape`; `editor` (if any) is merged over the parameters. Each history entry keeps the section it saved. */
function setup(editor: Record<string, unknown> | null, parameters: Record<string, unknown>[] = []) {
  const graph = new Graph();
  const node = new Node('shape', 'project.Shape', graph);
  graph.addElement(node);
  node.param('fog', true, { type: 'bool', label: 'Fog' });
  for (const [index, name] of PROPS.slice(1).entries()) node.param(name, index + 1, { type: 'float' });
  if (editor) graph.editor = { id: 'e', ...editor, parameters } as never;
  expressionEngine.setGraph(graph);
  const history: unknown[] = [];
  setSharedContext({ graph, onRecordHistory: () => { history.push(structuredClone(graph.toJSON().editor)); } } as never);
  const view = render(EditorParamsPanel, { props: { panelId: 'editor-main' } });
  const section = () => graph.editor as any;
  const param = (id: string) => section().parameters.find((item: { id: string }) => item.id === id);
  const build = () => fireEvent.click(view.getByRole('button', { name: 'Build panel' }));
  /** A drag from a handle to a drop target, as the browser sends it. */
  async function drag(from: HTMLElement, to: HTMLElement) {
    await fireEvent.dragStart(from);
    await fireEvent.dragOver(to);
    await fireEvent.drop(to);
    await fireEvent.dragEnd(from);
  }
  return { graph, view, section, param, build, drag, history };
}


beforeEach(() => { clearHistory(); localStorage.clear(); });
afterEach(cleanup);

describe('Build panel', () => {
  it('is off by default and leaves the rows as they were', () => {
    const { view } = setup({}, [plain('density', { group: 'Look' }), plain('tint')]);
    expect(view.getByRole('button', { name: 'Build panel' }).getAttribute('aria-pressed')).toBe('false');
    expect(view.queryAllByRole('button', { name: /^Move / })).toHaveLength(0);
    expect(view.container.querySelectorAll('.build-slot')).toHaveLength(0);
    expect(view.container.querySelectorAll('.parameter')).toHaveLength(2);
  });

  it('drops a row on a heading: its group and order change, as one undo step, keeping every other field', async () => {
    const original = { 'x-note': { keep: true }, groups: ['Look'] };
    const { view, section, param, build, drag, history } = setup(original, [
      plain('density', { group: 'Look', order: 1 }), plain('size', { group: 'Look', order: 2 }), plain('tint', { help: 'Hue', 'x-own': 3 }),
    ]);
    const before = structuredClone(section());
    await build();
    await drag(view.getByRole('button', { name: 'Move Tint' }), view.getByRole('group', { name: 'Drop before Look' }));
    expect(param('tint')).toEqual({ id: 'tint', node: 'shape', prop: 'tint', label: 'Tint', help: 'Hue', 'x-own': 3, group: 'Look', order: 3 });
    expect(section()['x-note']).toEqual({ keep: true });
    expect(history).toEqual([before]);
    // Before another row: it lands above it, and the group is renumbered.
    await drag(view.getByRole('button', { name: 'Move Tint' }), view.getByRole('button', { name: 'Move Density' }).closest('.build-slot') as HTMLElement);
    expect(['density', 'size', 'tint'].map(id => param(id).order)).toEqual([2, 3, 1]);
    expect(history).toHaveLength(2);
  });

  it('drops a heading on a tab: the folder takes the tab and its rows follow it', async () => {
    const { view, section, param, build, drag, history } = setup({ tabs: ['Look', 'Shape'] }, [
      plain('density', { tab: 'Look' }), plain('size', { group: 'Form', tab: 'Look' }),
    ]);
    await build();
    await drag(view.getByRole('button', { name: 'Move Form' }), view.getByRole('tab', { name: 'Shape' }));
    expect(section().folders).toEqual([{ group: 'Form', tab: 'Shape' }]);
    expect(param('size')).not.toHaveProperty('tab');
    expect(history).toHaveLength(1);
    await fireEvent.click(view.getByRole('tab', { name: 'Shape' }));
    expect(view.getByRole('button', { name: 'Move Size' })).toBeTruthy();
  });

  it('drops numbers on a row\'s X/Y/Z slot: they share one row and draw as one line', async () => {
    const { view, param, build, drag, history } = setup({}, [
      plain('sx', { label: 'Scale X' }), plain('sy', { label: 'Scale Y' }), plain('sz', { label: 'Scale Z' }),
    ]);
    await build();
    await drag(view.getByRole('button', { name: 'Move Scale Y' }), view.getByRole('group', { name: 'Same row as Scale X' }));
    await drag(view.getByRole('button', { name: 'Move Scale Z' }), view.getByRole('group', { name: 'Same row as Scale X' }));
    expect(['sx', 'sy', 'sz'].map(id => param(id).row)).toEqual(['Scale', 'Scale', 'Scale']);
    expect(history).toHaveLength(2);
    await build();
    expect(view.container.querySelectorAll('.line input.number-input')).toHaveLength(3);
  });

  it('drops a parameter on a heading\'s switch slot to make it the folder switch', async () => {
    const { view, section, build, drag } = setup({}, [plain('fog', { group: 'Mist' }), plain('density', { group: 'Mist' })]);
    await build();
    await drag(view.getByRole('button', { name: 'Move Fog' }), view.getByRole('group', { name: 'Switch of Mist' }));
    expect(section().folders).toEqual([{ group: 'Mist', toggle: 'fog' }]);
    expect(validateEditorKeys(section()).filter(issue => issue.severity === 'error')).toEqual([]);
  });

  it('does the same from the keyboard: move up and down, move to a group, set disabledWhen', async () => {
    const { view, param, build, history } = setup({}, [plain('fog'), plain('density'), plain('size', { group: 'Form' })]);
    await build();
    const handle = view.getByRole('button', { name: 'Move Density' });
    await fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect([param('density').order, param('fog').order]).toEqual([1, 2]);
    await fireEvent.click(view.getByRole('button', { name: 'Arrange Density' }));
    await fireEvent.click(view.getByRole('button', { name: 'Move down' }));
    expect([param('fog').order, param('density').order]).toEqual([1, 2]);
    await fireEvent.change(view.getByRole('combobox', { name: 'Group of Density' }), { target: { value: 'Form' } });
    expect(param('density').group).toBe('Form');
    await fireEvent.change(view.getByRole('combobox', { name: 'Greyed out when: parameter' }), { target: { value: 'fog' } });
    await fireEvent.input(view.getByRole('textbox', { name: 'Greyed out when: value' }), { target: { value: 'false' } });
    await fireEvent.submit(view.getByRole('form', { name: 'Greyed out when for Density' }));
    expect(param('density').disabledWhen).toEqual({ param: 'fog', equals: false });
    expect(history).toHaveLength(4);
  });

  it('leaves a graph with no editor section, and a legacy section nobody drags, untouched', async () => {
    const bare = setup(null);
    expect(bare.view.queryByRole('button', { name: 'Build panel' })).toBeNull();
    expect(bare.graph.editor).toBeUndefined();
    cleanup();
    const legacy = setup({ groups: ['Look'] }, [plain('density', { group: 'Look' }), plain('tint')]);
    const before = legacy.section();
    const json = JSON.stringify(before);
    await legacy.build();
    // A row dropped where it already is changes nothing and records nothing.
    const handle = legacy.view.getByRole('button', { name: 'Move Density' });
    await legacy.drag(handle, handle.closest('.build-slot') as HTMLElement);
    await legacy.build();
    expect(legacy.section()).toBe(before);
    expect(JSON.stringify(legacy.section())).toBe(json);
    expect(legacy.history).toEqual([]);
  });

  it('saves what its drops wrote, the section editor-panel-builder-export.test.ts ships through cascade export', async () => {
    const { view, graph, build, drag, history } = setup(ROUND_TRIP.editor, ROUND_TRIP.parameters);
    const start = structuredClone(graph.editor!);
    await build();
    for (const step of ROUND_TRIP.drops)
      await drag(view.getByRole('button', { name: step.handle }), view.getByRole(step.target[0] as 'group', { name: step.target[1] }));
    expect(history).toHaveLength(ROUND_TRIP.drops.length);
    const expected = ROUND_TRIP.drops.reduce((editor, step) => dropEdit(editor, step.drag, step.at), start);
    expect(graph.toJSON().editor).toEqual(expected);
    expect(Graph.fromJSON(JSON.parse(JSON.stringify(graph.toJSON()))).editor).toEqual(expected);
  });
});

