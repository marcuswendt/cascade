/** A viewport hook that sees the graph: a shape and a camera node feeding the viewed node. */
import { describe, expect, it, vi } from 'vitest';

import type { ViewportHook, ViewportHookContext } from '../packages/contracts/src/index';
import { Graph } from '../src/nodes/Graph';
import { Node } from '../src/nodes/Node';
import { InputNode } from '../src/nodes/core/nodes/InputNode';
import { OutputNode } from '../src/nodes/core/nodes/OutputNode';
import { SubnetNode } from '../src/nodes/core/nodes/SubnetNode';
import { hookSources } from '../src/editor/viewport/hookInputs';
import { evaluateHook, selectedObject } from '../src/editor/viewport/overlayScene';
import { beginHandleDrag, handleNode, handleParts } from '../src/editor/viewport/transformHandles';
import { cookedProps } from '../src/nodes/cookOverrides';
import { createRefiner } from '../src/editor/viewport/refine';
import { parameterGesture, valuesBefore } from '../src/editor/viewport/viewportControls';

const CAMERA = { yaw: 30, pitch: 10, camDist: 5, fov: 40, zoom: 1, offsetX: 0, offsetY: 0 };

function add(graph: Graph, id: string, props: Record<string, unknown>, inputs: string[] = []): Node {
  const node = new Node(id, id, graph);
  (node as Node & { modulePath?: string }).modulePath = `project.${id}`;
  for (const [name, value] of Object.entries(props)) node.param(name, value);
  for (const name of inputs) node.in(name, null);
  node.out('out');
  graph.addElement(node);
  return node;
}
const wire = (graph: Graph, from: Node, to: Node, port = 0) => graph.connect(from.outputs[0], to.inputs[port]);

function fixture() {
  const graph = new Graph();
  const shape = add(graph, 'shape', { x: 0.5, y: 0, z: 0, size: 1 }, ['back']), camera = add(graph, 'camera', CAMERA);
  const view = add(graph, 'view', { steps: 64 }, ['form', 'cam', 'spare']);
  wire(graph, shape, view, 0);
  wire(graph, camera, view, 1);
  return { graph, shape, camera, view };
}
const graphOf = (graph: Graph, view: Node, cameraNode?: string) => ({
  inputs: () => hookSources(view).inputs, params: (id: string) => graph.getNode(id)?.parameters, ...(cameraNode ? { cameraNode } : {}),
});

describe('hook inputs', () => {
  it('gives each connected input its node, module, props and own inputs', () => {
    const { graph, shape, view } = fixture();
    wire(graph, add(graph, 'seed', { n: 3 }), shape);
    const { inputs, ids } = hookSources(view);
    expect(Object.keys(inputs)).toEqual(['form', 'cam']);
    expect(inputs.form).toMatchObject({ nodeId: 'shape', module: 'project.shape', props: { x: 0.5, size: 1 }, inputs: { back: { nodeId: 'seed', props: { n: 3 } } } });
    expect([...ids].sort()).toEqual(['camera', 'seed', 'shape']);
  });

  it('changes its values with an edit upstream, and its structure with a wire', () => {
    const { graph, shape, view } = fixture(), before = hookSources(view);
    shape.setParameter('x', 2);
    const after = hookSources(view);
    expect(after.structure).toBe(before.structure);
    expect(after.values).not.toEqual(before.values);
    graph.disconnect(view.inputs[1]!.connections[0]!.id);
    expect(hookSources(view).structure).not.toBe(before.structure);
  });

  it('sees through a subnet, in and out', () => {
    const { graph, shape, view } = fixture(), subnet = new SubnetNode('net', graph);
    graph.addElement(subnet);
    const enter = new InputNode('enter', graph), leave = new OutputNode('leave', graph), inner = add(graph, 'inner', { k: 1 }, ['a']);
    for (const child of [enter, leave]) graph.addElement(child);
    for (const child of [enter, inner, leave]) subnet.addChild(child);
    wire(graph, enter, inner);
    wire(graph, inner, leave);
    wire(graph, shape, subnet);
    wire(graph, subnet, view, 2);
    expect(hookSources(view).inputs.spare).toMatchObject({ nodeId: 'inner', inputs: { a: { nodeId: 'shape' } } });
  });

  it('leaves out a wire that closes a loop', () => {
    const { shape, view } = fixture();
    // Graph.connect may refuse a loop; a document can still hold one.
    shape.inputs[0]!.connections.push({ id: 'loop', from: { nodeId: 'view', portId: view.outputs[0]!.id }, to: { nodeId: 'shape', portId: shape.inputs[0]!.id } } as never);
    expect(hookSources(view).inputs.form!.inputs).toEqual({});
  });
});

describe('handles on other nodes', () => {
  const start = (handle: object) => {
    const { graph, shape, camera, view } = fixture(), named = (id = 'view') => graph.getNode(id);
    const object = { id: 'ball', node: 'shape', pivot: [0.5, 0, 0] as const, handles: { move: handle } };
    const overlay = evaluateHook(() => ({ objects: [object] }), 'view', view.parameters, 1, null)!;
    const frame = { view: overlay.view, width: 500, height: 500 }, params = named(handleNode(object, 'move'))!.parameters.map(({ name, value }) => ({ name, value }));
    const part = handleParts(object, 'move', frame, params).find(candidate => candidate.axis === 0)!, [x, y] = part.points[1]!;
    const update = beginHandleDrag({ object, tool: 'move', part, frame, params, x, y })!;
    const order: string[] = [], write = parameterGesture(named, () => order.push('history'));
    const value = (node: Node, name: string) => node.parameters.find(p => p.name === name)!.value as number;
    return { overlay, shape, camera, view, update, write, order, named, value, x, y };
  };

  it('writes to the node that owns the object', () => {
    const { shape, update, write, order, value, x, y } = start({ target: ['x', 'y', 'z'] });
    write(update(x + 50, y));
    write(update(x + 100, y));
    expect(value(shape, 'x')).toBeCloseTo(0.9, 2);
    expect(order).toEqual(['history']);
  });

  it('writes two nodes as one undo step, and puts both back on Escape', () => {
    const { shape, camera, update, write, order, named, value, x, y } = start({
      write: ([at]: readonly number[]) => [{ name: 'x', value: at }, { node: 'camera', name: 'offsetX', value: at! * 2 }],
    });
    const before = valuesBefore(named, update(x, y));
    write(update(x + 100, y));
    expect([value(shape, 'x'), value(camera, 'offsetX')]).toEqual([expect.closeTo(0.9, 2), expect.closeTo(1.8, 2)]);
    write(before);
    expect([value(shape, 'x'), value(camera, 'offsetX'), order.length]).toEqual([0.5, 0, 1]);
  });

  it('finds the selected object only on the node that owns it', () => {
    const { overlay } = start({ target: ['x', 'y', 'z'] });
    expect(selectedObject(overlay, 'view', { nodeId: 'shape', itemId: 'ball' })?.id).toBe('ball');
    expect(selectedObject(overlay, 'view', { nodeId: 'view', itemId: 'ball' })).toBeNull();
  });
});

it('refines a prop on another node only once the viewed node has cooked too', () => {
  const fake = (isDirty: boolean) => ({ isDirty, hasSettledFailure: false, inputs: [], parameters: [{ name: 'steps', value: 64 }], markDirty() {} });
  const march = fake(false), viewed = fake(true), refiner = createRefiner(), rule = { node: 'march', prop: 'steps', moving: 8, levels: [32] };
  const step = (moved: boolean, now: number) => { refiner.step(march as never, rule, moved, now, viewed as never); return cookedProps(march as never).steps; };
  expect([step(true, 0), step(false, 300), step(false, 600)]).toEqual([8, 32, 32]);
  viewed.isDirty = false;
  expect(step(false, 900)).toBe(64);
  refiner.destroy();
});

it('refines to the stored value when a node in between has failed, since the viewed node never cooks', () => {
  const fake = (id: string, from: string[], more = {}) => ({
    id, isDirty: false, hasSettledFailure: false, parameters: [{ name: 'steps', value: 64 }], markDirty() {},
    inputs: from.map(nodeId => ({ connections: [{ from: { nodeId } }] })), ...more,
  });
  const nodes = [fake('march', []), fake('middle', ['march'], { isDirty: true, hasSettledFailure: true }), fake('view', ['middle'], { isDirty: true })];
  const [march, , viewed] = nodes, refiner = createRefiner(), rule = { node: 'march', prop: 'steps', moving: 8, levels: [32] };
  const nodeOf = (id: string) => nodes.find(node => node.id === id) as never;
  const step = (moved: boolean, now: number) => { refiner.step(march as never, rule, moved, now, viewed as never, nodeOf); return cookedProps(march as never).steps; };
  expect([step(true, 0), step(false, 300), step(false, 600)]).toEqual([8, 32, 64]);
  refiner.destroy();
});

describe('the rig on another node', () => {
  it('derives the camera from it, and calls the hook once when the node is known', () => {
    const { graph, camera, view } = fixture();
    const hook = vi.fn<ViewportHook>(({ inputs }) => ({ rig: { node: inputs.cam!.nodeId } }));
    const own = evaluateHook(() => ({}), 'camera', camera.parameters, 1, null)!;
    expect(evaluateHook(hook, 'view', view.parameters, 1, null, graphOf(graph, view))!.camera).toEqual(own.camera);
    expect(hook).toHaveBeenCalledTimes(2);
    evaluateHook(hook, 'view', view.parameters, 1, null, graphOf(graph, view, 'camera'));
    expect(hook).toHaveBeenCalledTimes(3);
    expect(hook.mock.calls[2]![0].camera).toEqual(own.camera);
  });

  it('costs a hook that never reads inputs nothing', () => {
    const { camera } = fixture(), inputs = vi.fn(() => ({})), params = vi.fn();
    const hook = vi.fn<ViewportHook>(({ props, camera: seen }: ViewportHookContext) => ({ guides: [{ kind: 'point', at: seen.position, size: props.zoom as number }] }));
    evaluateHook(hook, 'camera', camera.parameters, 1, null, { inputs, params });
    expect([hook.mock.calls.length, inputs.mock.calls.length, params.mock.calls.length]).toEqual([1, 0, 0]);
  });
});
