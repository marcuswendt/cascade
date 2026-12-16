/** Progressive refine: cheaper cooks while moving, the stored value at rest, nothing stored or undone. */
import { get } from 'svelte/store';
import { afterEach, expect, it } from 'vitest';

import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { cookedProps, withStoredProps } from '@/nodes/cookOverrides';
import { historyState } from '@/editor/stores/historyStore';
import { createRefiner, refineSteps } from '@/editor/viewport/refine';
import { readSettings, wheelMove } from '@/editor/viewport/viewportControls';
import { serializeGraph } from '@/utils/fileSystem';

const rule = { prop: 'steps', moving: 16, levels: [48], idle: 100 };
const refiners: Array<ReturnType<typeof createRefiner>> = [];
afterEach(() => refiners.splice(0).forEach(refiner => refiner.destroy()));

function subject() {
  const graph = new Graph(), node = new Node('subject', 'Test', graph), cooked: unknown[] = [];
  graph.addElement(node);
  node.param('steps', 96, { type: 'float' } as never);
  node.setFunction(() => { cooked.push(cookedProps(node).steps); });
  const refiner = createRefiner();
  refiners.push(refiner);
  return { graph, node, cooked, refiner, cook: () => graph.execute() };
}

it('steps from moving through the levels that lie before the stored value', () => {
  expect(refineSteps({ prop: 'steps', moving: 16, levels: [8, 48, 96, 200] }, 96)).toEqual([16, 48]);
  expect(refineSteps({ prop: 'size', moving: 4, levels: [2] }, 1)).toEqual([4, 2]);
  expect(refineSteps(rule, 16)).toEqual([]);
  expect(refineSteps(rule, 'x')).toEqual([]);
});

it('ends on the stored value, with the document and history untouched, and does not cook again', async () => {
  const { graph, node, cooked, refiner, cook } = subject();
  await cook();
  const before = JSON.stringify(graph.toJSON()), history = get(historyState);
  cooked.length = 0;
  for (const [moved, now] of [[true, 0], [true, 50], [false, 120], [false, 160], [false, 170], [false, 180]] as const) {
    refiner.step(node, rule, moved, now);
    if (node.isDirty) await cook();
    expect(JSON.stringify(graph.toJSON())).toBe(before);
  }
  expect(cooked).toEqual([16, 48, 96]);
  for (let now = 200; now < 2000; now += 100) refiner.step(node, rule, false, now);
  expect(node.isDirty).toBe(false);
  expect(get(historyState)).toBe(history);
});

it('reads a wheel as a trackpad only when told to, and remembers the choice', () => {
  const swipe = { deltaX: 8, deltaY: -20, ctrlKey: false, shiftKey: false };
  for (const mode of ['auto', 'off'] as const) expect(wheelMove(mode, swipe)).toEqual({ kind: 'dolly', notches: 0.2 });
  expect(wheelMove('on', swipe)).toEqual({ kind: 'orbit', dx: -8, dy: 20 });
  expect(wheelMove('on', { ...swipe, shiftKey: true }).kind).toBe('pan');
  expect(wheelMove('on', { ...swipe, ctrlKey: true })).toEqual({ kind: 'dolly', notches: 2 });
  expect(readSettings('{"trackpad":"on"}').trackpad).toBe('on');
  expect(readSettings('{"trackpad":"maybe"}').trackpad).toBe('auto');
});

it('waits for a level to cook before the next', () => {
  const { node, refiner } = subject();
  refiner.step(node, rule, true, 0);
  refiner.step(node, rule, false, 100);
  refiner.step(node, rule, false, 900);
  expect(cookedProps(node).steps).toBe(48);
});

it('is put back by a save, a change of node, a missing rule and stop, and refused during an export', async () => {
  const { graph, node, refiner } = subject(), steps = () => cookedProps(node).steps;
  const move = () => { refiner.step(node, rule, true, 0); };
  for (const end of [() => serializeGraph(graph), () => refiner.step(null, rule, false, 1), () => refiner.step(node, undefined, false, 1), () => refiner.stop()]) {
    move();
    expect(steps()).toBe(16);
    end();
    expect(steps()).toBe(96);
  }
  move();
  await withStoredProps(async () => { expect(steps()).toBe(96); move(); expect(steps()).toBe(96); });
  refiner.step(node, undefined, true, 2);
  expect(steps()).toBe(96);
});
