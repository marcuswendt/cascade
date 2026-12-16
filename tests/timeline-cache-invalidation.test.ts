/**
 * What clears the Timeline's frame cache: an edit does, the frame moving does not.
 */
import { describe, expect, it } from 'vitest';
import { CascadeContext } from '@/engine/cascade';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';

function setup() {
  const context = new CascadeContext();
  const graph = new Graph();
  context.setGraph(graph);
  const node = new Node('wave', 'TestType', graph);
  graph.addElement(node);
  node.addParm('amount', { type: 'float', default: 1 } as any);
  node.setTimeDependent(true);
  let edits = 0;
  graph.scheduler.onEdit(() => { edits += 1; });
  return { context, node, edits: () => edits };
}

describe('frame cache invalidation signal', () => {
  it('a parameter change counts as an edit', () => {
    const { node, edits } = setup();
    node.setParm('amount', 2);
    expect(edits()).toBeGreaterThan(0);
  });

  it('moving the frame does not, though it dirties time-dependent nodes', () => {
    const { context, node, edits } = setup();
    const before = edits();
    context.markTimeDependentDirty();
    expect(node.isDirty).toBe(true);
    expect(edits()).toBe(before);
  });
});
