// @vitest-environment jsdom
/** What keeps an outside change to the file from reloading over work in Studio. */
import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { GraphEditorAdapter } from '@/editor/GraphEditorAdapter';
import { StudioGraphController } from '@/editor/StudioGraphController';
import { studioCanvasHost } from '@/editor/canvasHost';
import { canUndo, clearHistory } from '@/editor/stores/historyStore';
import { canvasEdit, canvasSaved } from '@/editor/stores/canvasEdits';
import { authoredFingerprint, documentFingerprint } from '@/editor/graphDocumentWatch';
import { serializeGraph } from '@/utils/fileSystem';

const load = (): any => GraphEditorAdapter.fromJSON({
  version: '0.2', metadata: { name: 'Art' },
  nodes: [{ id: 'a', module: 'custom.a', position: [0, 0] }, { id: 'b', module: 'custom.b', position: [300, 0] }],
  connections: [[['a', 0, 'out'], ['b', 0, 'v']]],
} as any).getGraph();
const saved = (graph: any) => JSON.parse(serializeGraph(graph));

beforeEach(() => { clearHistory(); canvasSaved(); });

describe('canvas edits', () => {
  it('a drag counts as unsaved until the next save', () => {
    studioCanvasHost.recordHistory(load(), null, null);
    expect(get(canvasEdit)).not.toBeNull();
    canvasSaved();
    expect(get(canvasEdit)).toBeNull();
  });

  it('a click that never moved the node is taken back, with its undo step', () => {
    const revoke = studioCanvasHost.recordHistory(load(), null, null)!;
    revoke();
    expect([get(canvasEdit), get(canUndo)]).toEqual([null, false]);
  });

  it('taking back a click leaves an earlier drag unsaved', () => {
    const graph = load();
    studioCanvasHost.recordHistory(graph, null, null);
    studioCanvasHost.recordHistory(graph, null, null)!();
    expect(get(canvasEdit)).not.toBeNull();
  });
});

describe('the fingerprint the reload guard compares', () => {
  it('stays the same when the graph only cooks, which adds wires and inputs to the document', async () => {
    const graph = load();
    graph.getNode('a').setFunction((node: any) => { node.out('out').setValue(1); });
    graph.getNode('b').setFunction((node: any) => { node.in('v', 0); node.in('gain', 2); });
    const before = saved(graph);
    for (const node of graph.nodes) await node.execute();
    new StudioGraphController(() => graph).restoreConnections();
    expect(documentFingerprint(saved(graph))).not.toBe(documentFingerprint(before));
    expect(authoredFingerprint(saved(graph))).toBe(authoredFingerprint(before));
  });

  it('changes when a node moves, is removed, or is bypassed', () => {
    const graph = load();
    const prints = [authoredFingerprint(saved(graph))];
    graph.getNode('a').position = { x: 5, y: 0 };
    prints.push(authoredFingerprint(saved(graph)));
    graph.getNode('a').bypass = true;
    prints.push(authoredFingerprint(saved(graph)));
    graph.removeNode('b');
    prints.push(authoredFingerprint(saved(graph)));
    expect(new Set(prints).size).toBe(4);
  });
});
