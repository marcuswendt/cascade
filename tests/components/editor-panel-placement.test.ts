// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EditorParamsPanel from '@/editor/panels/EditorParamsPanel.svelte';
import { dockviewStore } from '@/editor/dockview/dockview-store.svelte';
import { setSharedContext } from '@/editor/dockview/renderer';
import { EDITOR_PANEL_ID } from '@/editor/editorMode';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';

function panel(declared: { module: string; placement?: string }) {
  const graph = new Graph();
  const node = new Node('n', 'project.n', graph);
  graph.addElement(node);
  node.param('radius', 5, { type: 'float' });
  graph.editor = { id: 'e', parameters: [{ id: 'radius', node: 'n', prop: 'radius', label: 'Radius' }], presets: [{ id: 'big', label: 'Big', values: { radius: 9 } }], panel: declared } as never;
  setSharedContext({ graph } as never);
  return render(EditorParamsPanel, { props: { panelId: EDITOR_PANEL_ID } });
}

describe('editor.panel placement in Editor mode', () => {
  it('extend keeps the generated rows', () => {
    expect(panel({ module: 'panels/Knobs/index.ts' }).queryByText('Radius')).toBeTruthy();
  });
  it('replace leaves presets and drops the rows, without the empty message', () => {
    const view = panel({ module: 'panels/Knobs/index.ts', placement: 'replace' });
    expect(view.queryByText('Radius')).toBeNull();
    expect(view.queryByText('Big')).toBeTruthy();
    expect(view.queryByText(/No published parameters/)).toBeNull();
  });
  it('replace keeps the rows when Studio cannot show the panel', () => {
    expect(panel({ module: 'editor/panel.ts', placement: 'replace' }).queryByText('Radius')).toBeTruthy();
  });
});

describe('the project panel beside the parameters', () => {
  const store = dockviewStore as any;
  const { _api, _editorMode } = store;
  afterEach(() => { store._api = _api; store._editorMode = _editorMode; });

  function column(added: string[]) {
    const setSize = vi.fn();
    const groups: Record<string, unknown> = { [EDITOR_PANEL_ID]: { api: { height: 400 } }, knobs: { api: { height: 400, setSize } } };
    store._api = { getPanel: (id: string) => ({ group: groups[id] }) };
    store._editorMode = { added };
    return setSize;
  }

  it('takes the height its content needs, up to its share of the column', () => {
    const setSize = column(['knobs']);
    dockviewStore.fitEditorPanel('knobs', 120, 0.5);
    expect(setSize).toHaveBeenLastCalledWith({ height: 120 });
    dockviewStore.fitEditorPanel('knobs', 2000, 0.75);
    expect(setSize).toHaveBeenLastCalledWith({ height: 600 });
  });
  it('is left alone when Editor mode did not add it', () => {
    const setSize = column([]);
    dockviewStore.fitEditorPanel('knobs', 120, 0.5);
    expect(setSize).not.toHaveBeenCalled();
  });
});
