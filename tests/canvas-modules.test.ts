import { describe, expect, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { collectFanInSources, connectFanInSources } from '@cascade/canvas/canvas/variadicFanIn';
import { pickDropPort } from '@cascade/canvas/canvas/connectionDrop';
import { placeNewNode } from '@cascade/canvas/canvas/nodeCreation';
import { buildClipboardPayload, collectClipboardSelection, pasteClipboardData } from '@cascade/canvas/canvas/clipboardOps';

const port = (name: string, connections = 0) => ({
  id: name,
  name,
  variadic: true,
  options: {},
  connections: Array.from({ length: connections }, (_, i) => ({ id: `${name}-${i}` })),
});

function fakeGraph() {
  const nodes = new Map<string, any>();
  const connected: Array<[unknown, unknown]> = [];
  return {
    nodes: [] as any[],
    connections: [] as any[],
    connected,
    addTestNode(id: string, outputs: unknown[] = [{ id: `${id}.out` }]) {
      const node = { id, outputs, position: { x: 0, y: 0 } };
      nodes.set(id, node);
      this.nodes.push(node);
      return node;
    },
    getNode: (id: string) => nodes.get(id) ?? null,
    getAnnotation: () => null,
    connect: (a: unknown, b: unknown) => void connected.push([a, b]),
  };
}

describe('variadic fan-in', () => {
  it('skips the source and the target, and nodes without outputs', () => {
    const graph = fakeGraph();
    graph.addTestNode('a');
    graph.addTestNode('b');
    graph.addTestNode('target');
    graph.addTestNode('empty', []);
    const sources = collectFanInSources(graph as any, ['a', 'b', 'target', 'empty'], [], 'a', 'target');
    expect(sources.map(s => s.element.id)).toEqual(['b']);
  });

  it('wires each source into the next variadic port, growing the group', () => {
    const graph = fakeGraph();
    const target: any = {
      inputs: [port('image_0', 1)],
      syncVariadicPorts() {
        for (const n of ['image_1', 'image_2']) {
          if (!this.inputs.some((p: any) => p.name === n)) this.inputs.push(port(n));
        }
      },
    };
    connectFanInSources(graph as any, target, target.inputs[0], [
      { element: {}, output: 'o1' },
      { element: {}, output: 'o2' },
    ]);
    expect(graph.connected.map(([out, input]) => [out, (input as any).name])).toEqual([
      ['o1', 'image_1'],
      ['o2', 'image_2'],
    ]);
  });

  it('does nothing for a port name without an index', () => {
    const graph = fakeGraph();
    connectFanInSources(graph as any, { syncVariadicPorts() {}, inputs: [] }, { name: 'image' }, [{ element: {}, output: 'o' }]);
    expect(graph.connected).toEqual([]);
  });
});

describe('pickDropPort', () => {
  it('takes the first unconnected port of a variadic group', () => {
    const element = { inputs: [port('image_0', 1), port('image_1')] };
    expect(pickDropPort(element, 'image_0', 'image').name).toBe('image_1');
  });

  it('falls back to the port that was hit when the group is full and cannot grow', () => {
    const element = { inputs: [port('image_0', 1)] };
    expect(pickDropPort(element, 'image_0', 'image').name).toBe('image_0');
  });

  it('looks the port up by id when not variadic', () => {
    const element = { inputs: [port('a'), port('b')] };
    expect(pickDropPort(element, 'b', null).name).toBe('b');
  });
});

describe('placeNewNode', () => {
  it('goes below the anchor, and steps down past occupied slots', () => {
    const graph = fakeGraph();
    const anchor = graph.addTestNode('anchor');
    anchor.position = { x: 100, y: 100 };
    const blocker = graph.addTestNode('blocker');
    blocker.position = { x: 100, y: 190 };
    expect(placeNewNode(graph as any, { x: 0, y: 0 }, anchor as any)).toEqual({ x: 100, y: 280 });
  });

  it('keeps the starting point without an anchor', () => {
    expect(placeNewNode(fakeGraph() as any, { x: 5, y: 6 }, null)).toEqual({ x: 5, y: 6 });
  });
});

describe('clipboard payload', () => {
  it('carries the selected nodes and only the connections between them', () => {
    const graph: any = fakeGraph();
    for (const id of ['a', 'b', 'c']) graph.addTestNode(id).toJSON = () => ({ id });
    graph.connections = [
      { from: { nodeId: 'a' }, to: { nodeId: 'b' } },
      { from: { nodeId: 'b' }, to: { nodeId: 'c' } },
    ];
    graph.toJSON = () => ({ annotations: [] });
    const selection = collectClipboardSelection(graph, ['a', 'b', 'gone'], [], null);
    const payload = buildClipboardPayload(graph, 'cascade/copy', selection);
    expect(payload.type).toBe('cascade/copy');
    expect(payload.nodes).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(payload.connections).toHaveLength(1);
  });
});

describe('copy and paste', () => {
  it('keeps a node colour, and gives an uncoloured node none', async () => {
    const graph = new Graph();
    const tinted = graph.addNode('project.a', { x: 0, y: 0 });
    tinted.color = '#d97706';
    tinted.captionSide = 'right';
    const plain = graph.addNode('project.b', { x: 0, y: 100 });
    const payload = buildClipboardPayload(graph, 'cascade/copy', { nodes: [tinted, plain], annotations: [] } as any);
    const { nodes } = JSON.parse(JSON.stringify(payload));
    const pasted = await pasteClipboardData({ graph, studioGraph: graph, currentNetwork: null, addChildToNetwork: () => {} } as any, { nodes });
    expect(pasted.map((node) => node.color ?? null)).toEqual(['#d97706', null]);
    expect(pasted.map((node) => node.captionSide ?? null)).toEqual(['right', null]);
  });
});
