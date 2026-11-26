/**
 * Connecting nodes does not rescan unrelated connections: a count of the
 * connection list's `find` predicate calls, not a timing, so it runs in the
 * default suite (the timing tests are in tests/performance, `verify --perf`).
 */

import { describe, it, expect, vi } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import type { InputPort, OutputPort } from '@/types/node.types';

interface SimpleNode extends Node {
  inputPort: InputPort<number>;
  outputPort: OutputPort<number>;
}

function createSimpleNode(id: string, graph: Graph): SimpleNode {
  const node = new Node(id, 'Simple', graph) as SimpleNode;
  node.inputPort = node.in<number>('value', 0);
  node.outputPort = node.out<number>('result');

  node.setFunction(async () => {
    node.outputPort.setValue(node.inputPort.value);
  });

  return node;
}

describe('connection lookups', () => {
  it('does not rescan unrelated connections while building a sparse graph', () => {
    const graph = new Graph();
    vi.spyOn(graph.scheduler, 'schedule').mockImplementation(() => {});
    const nodes: SimpleNode[] = [];
    for (let i = 0; i < 201; i++) {
      const node = createSimpleNode(`node${i}`, graph);
      graph.addElement(node);
      nodes.push(node);
    }

    let inspectedConnections = 0;
    const find = graph.connections.find.bind(graph.connections);
    graph.connections.find = ((predicate: (...args: any[]) => boolean, thisArg?: unknown) => find((connection, index, connections) => {
      inspectedConnections++;
      return predicate.call(thisArg, connection, index, connections);
    })) as typeof graph.connections.find;

    for (let i = 0; i < 200; i++) {
      graph.connect(nodes[i].outputPort, nodes[i + 1].inputPort);
    }

    expect(graph.connections).toHaveLength(200);
    expect(inspectedConnections).toBeLessThan(400);
  });
});
