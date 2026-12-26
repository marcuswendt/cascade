import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { Graph } from '@/nodes/Graph';
import {
  canRedo,
  canUndo,
  clearHistory,
  popUndo,
  recordSnapshotImmediate,
  recordSnapshotRevocable
} from '@/editor/stores/historyStore';

// A press on a node records an undo step before it knows whether the pointer will drag.
// A click that never moves takes that step back, so Undo does not do nothing.
describe('undo steps from a node press', () => {
  beforeEach(() => clearHistory());

  it('a press that does not drag leaves no undo step', () => {
    const graph = new Graph();
    const undo = recordSnapshotRevocable(graph, null, null);
    expect(get(canUndo)).toBe(true);
    undo();
    expect(get(canUndo)).toBe(false);
  });

  it('taking a click back keeps the redo stack that the press would have cleared', () => {
    const graph = new Graph();
    recordSnapshotImmediate(graph, null, null);
    popUndo(graph, null, null);
    expect(get(canRedo)).toBe(true);

    const undo = recordSnapshotRevocable(graph, null, null);
    expect(get(canRedo)).toBe(false);
    undo();
    expect(get(canRedo)).toBe(true);
    expect(get(canUndo)).toBe(false);
  });

  it('a press that did drag keeps its step', () => {
    const graph = new Graph();
    recordSnapshotRevocable(graph, null, null);
    expect(get(canUndo)).toBe(true);
    expect(popUndo(graph, null, null)).not.toBeNull();
  });
});
