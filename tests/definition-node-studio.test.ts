import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { getNodePathShort, nodeLibraries } from '@/editor/nodeTemplates';
import { Graph } from '@/nodes/Graph';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import type { NodeDefinition, NodeExecutionContext } from '../packages/contracts/src/index.js';
import { createRuntime } from '../packages/runtime/src/index.js';
import { analyseMesh } from '../packages/runtime/src/geometry/index.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';
import { classifyPreflight } from '@/cli/projectRuntime';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';

const interactionDefinition = {
  apiVersion: 1,
  runsOn: 'portable',
  inputs: {
    fire: { kind: 'trigger', description: 'Run with the selected mode.' },
    mode: {
      kind: 'data',
      type: 'string',
      default: 'first',
      control: 'select',
      options: ['first', 'second'],
    },
  },
  outputs: {
    selected: { kind: 'data', type: 'string' },
  },
} as const satisfies NodeDefinition;

function executeInteraction(context: NodeExecutionContext<typeof interactionDefinition>) {
  context.outputs.selected.set(`${context.inputs.mode}:${context.inputs.fire?.payload ?? ''}`);
}

const interactionRegistration = {
  kind: 'definition-v1',
  moduleId: 'cascade.test.Interaction',
  definition: interactionDefinition,
  loadExecute: async () => executeInteraction,
} satisfies DefinitionNodeRegistration<typeof interactionDefinition>;

// A node's own id is the only thing that lets two instances of one module
// write different scratch files. Both hosts cast the context they build, so
// tsc cannot catch a host that forgets the field — only a test can.
const identityDefinition = {
  apiVersion: 1,
  runsOn: 'portable',
  outputs: {
    id: { kind: 'data', type: 'string' },
  },
} as const satisfies NodeDefinition;

function executeIdentity(context: NodeExecutionContext<typeof identityDefinition>) {
  context.outputs.id.set(context.nodeId);
}

// A ranged vector prop, which `NumericMetadata` typed as `never` until
// 2026-09-08. This declaration failing to compile is the regression test — the
// assertions below only check that the range then reaches the parameter.
const rangedVectorDefinition = {
  apiVersion: 1,
  runsOn: 'portable',
  props: {
    offset: { type: 'vec2', default: [0, 0], min: -1, max: 1, step: 0.005 },
    size: { type: 'vec2i', default: [1024, 1024], min: 16, max: 4096, step: 64 },
  },
  outputs: {
    offset: { kind: 'data', type: 'vec2' },
  },
} as const satisfies NodeDefinition;

function executeRangedVector(context: NodeExecutionContext<typeof rangedVectorDefinition>) {
  context.outputs.offset.set(context.props.offset);
}

const rangedVectorRegistration = {
  kind: 'definition-v1',
  moduleId: 'cascade.test.RangedVector',
  definition: rangedVectorDefinition,
  loadExecute: async () => executeRangedVector,
} satisfies DefinitionNodeRegistration<typeof rangedVectorDefinition>;

// A prop that arrives already moving. `$F` rather than `$T` so a frame number
// reads straight out of the output and a wrong value is obvious.
const selfAnimatingDefinition = {
  apiVersion: 1,
  runsOn: 'portable',
  props: {
    time: { type: 'float', default: 0, expression: '$F' },
  },
  outputs: {
    time: { kind: 'data', type: 'float' },
  },
} as const satisfies NodeDefinition;

function executeSelfAnimating(context: NodeExecutionContext<typeof selfAnimatingDefinition>) {
  context.outputs.time.set(context.props.time);
}

const selfAnimatingRegistration = {
  kind: 'definition-v1',
  moduleId: 'cascade.test.SelfAnimating',
  definition: selfAnimatingDefinition,
  loadExecute: async () => executeSelfAnimating,
} satisfies DefinitionNodeRegistration<typeof selfAnimatingDefinition>;

// A prop with labelled options and an action button — the two pieces of prop
// metadata the dynamic style carried and definition-v1 did not, each of which
// lost something real when a sketch converted.
const controlsDefinition = {
  apiVersion: 1,
  runsOn: 'portable',
  props: {
    engine: {
      type: 'string',
      default: 'off',
      control: 'select',
      options: [
        { value: 'off', label: 'Off (pass through)' },
        { value: 'local', label: 'Local — Real-ESRGAN' },
        { value: 'magnific', label: 'Magnific — costs money' },
        { value: 'later', label: 'Not yet', disabled: true },
      ],
    },
    fit: { type: 'string', default: 'cover', control: 'select', options: ['cover', 'contain'] },
    moment: { type: 'string', default: '', action: 'panel:harbour-tides' },
  },
  outputs: { engine: { kind: 'data', type: 'string' } },
} as const satisfies NodeDefinition;

function executeControls(context: NodeExecutionContext<typeof controlsDefinition>) {
  context.outputs.engine.set(context.props.engine);
}

const controlsRegistration = {
  kind: 'definition-v1',
  moduleId: 'cascade.test.Controls',
  definition: controlsDefinition,
  loadExecute: async () => executeControls,
} satisfies DefinitionNodeRegistration<typeof controlsDefinition>;

const identityRegistration = {
  kind: 'definition-v1',
  moduleId: 'cascade.test.Identity',
  definition: identityDefinition,
  loadExecute: async () => executeIdentity,
} satisfies DefinitionNodeRegistration<typeof identityDefinition>;

describe('definition-v1 nodes in Studio', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeAll(async () => {
    await initializeNodeLibraries();
    registerDefinitionNodes([interactionRegistration, identityRegistration, rangedVectorRegistration, selfAnimatingRegistration, controlsRegistration]);
  });

  it('lists Feedback and Previous in the node picker', () => {
    const core = nodeLibraries.find(library => library.id === 'core');
    expect(core?.categories.flatMap(category => category.nodes).map(node => node.type))
      .toEqual(expect.arrayContaining(['cascade.core.Feedback', 'cascade.core.Previous']));
  });

  it('lists the runtime geometry library in the node picker', () => {
    const geometry = nodeLibraries.find(library => library.id === 'geo');
    expect(geometry?.categories.flatMap(category => category.nodes).map(node => node.type)).toEqual([
      'cascade.geo.Rectangle',
      'cascade.geo.Circle',
      'cascade.geo.Transform',
      'cascade.geo.Merge',
      'cascade.geo.CopyToPoints',
      'cascade.geo.SvgExport',
      'cascade.geo.Render',
      'cascade.geo.FromRects',
      'cascade.geo.Box',
      'cascade.geo.Sphere',
      'cascade.geo.Tube',
      'cascade.geo.Torus',
      'cascade.geo.Grid',
      'cascade.geo.Normal',
      'cascade.geo.MeshCheck',
      'cascade.geo.Boolean',
      'cascade.geo.ModelFile',
      'cascade.geo.Group',
      'cascade.geo.Delete',
      'cascade.geo.Attribute',
      'cascade.geo.AttributePromote',
      'cascade.geo.AttributeTransfer',
      'cascade.geo.Resample',
      'cascade.geo.Fuse',
      'cascade.geo.Clean',
      'cascade.geo.FillHoles',
      'cascade.geo.Connectivity',
      'cascade.geo.Measure',
      'cascade.geo.ForEach',
      'cascade.geo.Piece',
      'cascade.geo.Loop',
      'cascade.geo.LoopPiece',
      'cascade.geo.LoopEnd',
      'cascade.geo.PolyExtrude',
      'cascade.geo.Revolve',
      'cascade.geo.Mirror',
      'cascade.geo.Clip',
      'cascade.geo.Sweep',
      'cascade.geo.Subdivide',
      'cascade.geo.Scatter',
      'cascade.geo.Mountain',
      'cascade.geo.Bend',
      'cascade.geo.Twist',
      'cascade.geo.Taper',
      'cascade.geo.Ray',
      'cascade.geo.Reduce',
      'cascade.geo.Remesh',
      'cascade.geo.MeshToVolume',
      'cascade.geo.VolumeToMesh',
    ]);
    expect(getNodePathShort('cascade.geo.Transform')).toBe('geo.Transform');
  });

  it('turns a solid into a volume and back through the Studio host', async () => {
    const graph = new Graph();
    const box = graph.addNode('cascade.geo.Box', { x: 0, y: 0 });
    const volume = graph.addNode('cascade.geo.MeshToVolume', { x: 0, y: 100 });
    const mesh = graph.addNode('cascade.geo.VolumeToMesh', { x: 0, y: 200 });
    volume.inputs.find(port => port.name === 'divisions')!.value = 20;
    volume.inputs.find(port => port.name === 'padding')!.value = 5;
    mesh.inputs.find(port => port.name === 'isovalue')!.value = 0.1;
    graph.connect(box.outputs[0], volume.inputs[0]);
    graph.connect(volume.outputs[0], mesh.inputs[0]);
    await graph.execute();

    expect(volume.outputs[0].value).toMatchObject({ kind: 'geometry', primitiveCount: 1, volumes: [{ class: 'distance', size: [30, 30, 30] }] });
    // A unit cube grown by 0.1 with round edges and corners.
    const { solid, volume: size } = analyseMesh(mesh.outputs[0].value);
    expect(solid).toBe(true);
    expect(size).toBeCloseTo(1 + 6 * 0.1 + 3 * Math.PI * 0.1 ** 2 + (4 / 3) * Math.PI * 0.1 ** 3, 1);
  });

  it('runs capability-backed SVG export through the Studio host', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ path: './assets/images/studio.svg' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    const graph = new Graph();
    const exporter = graph.addNode('cascade.geo.SvgExport',
      'cascade.geo.FromRects', { x: 0, y: 0 });

    await graph.execute(exporter);

    expect(fetchMock).toHaveBeenCalledWith('/api/assets', expect.objectContaining({ method: 'POST' }));
    expect(exporter.outputs.find(port => port.name === 'svg')?.value).toContain('<svg');
    expect(exporter.outputs.find(port => port.name === 'asset')?.value).toEqual({
      path: './assets/images/studio.svg',
      mediaType: 'image/svg+xml',
    });
  });

  it('keeps generated variadic ports typed and cooks all connected geometry', async () => {
    const graph = new Graph();
    const first = graph.addNode('cascade.geo.Rectangle', { x: 0, y: 0 });
    const second = graph.addNode('cascade.geo.Rectangle', { x: 0, y: 100 });
    const merge = graph.addNode('cascade.geo.Merge', { x: 200, y: 50 });

    graph.connect(first.outputs[0], merge.inputs[0]);
    expect(merge.inputs[1]).toMatchObject({ name: 'input_1', dataType: 'geometry' });
    graph.connect(second.outputs[0], merge.inputs[1]);
    await graph.execute();

    expect(merge.outputs[0].value).toMatchObject({ kind: 'geometry', pointCount: 8 });
    expect(merge.inputs[2]).toMatchObject({ name: 'input_2', dataType: 'geometry' });
  });

  it('creates and cooks a runtime-native geometry node', async () => {
    const graph = new Graph();
    const rectangle = graph.addNode('cascade.geo.Rectangle', { x: 10, y: 20 });

    expect(rectangle.inputs.map(port => [port.name, port.dataType])).toEqual([
      ['size', 'vec2'],
      ['center', 'vec2'],
    ]);
    expect(rectangle.outputs.map(port => [port.name, port.dataType])).toEqual([
      ['geometry', 'geometry'],
    ]);

    rectangle.inputs[0].value = [4, 2];
    await graph.execute(rectangle);

    const geometry = rectangle.outputs[0].value;
    expect(geometry).toMatchObject({ kind: 'geometry', pointCount: 4 });
    expect(Array.from(geometry.point.P.data)).toEqual([
      -2, -1,
      2, -1,
      2, 1,
      -2, 1,
    ]);
  });

  it('restores definition inputs and props without duplicating their schema', async () => {
    const graph = Graph.fromJSON({
      version: '0.2',
      nodes: [{
        id: 'circle1',
        module: 'cascade.geo.Circle',
        source: 'stdlib',
        position: [0, 0],
        inputs: [
          { name: 'radius', defaultValue: [3, 2], dataType: 'vec2' },
          { name: 'divisions', defaultValue: 12, dataType: 'int' },
        ],
        params: [{ name: 'type', value: 'poly' }],
      }],
      connections: [],
    });

    const circle = graph.getNode('circle1');
    expect(circle?.inputs.find(port => port.name === 'radius')?.value).toEqual([3, 2]);
    expect(circle?.parameters).toHaveLength(1);
    expect(circle?.parameters[0]).toMatchObject({
      name: 'type',
      value: 'poly',
      defaultValue: 'bezier',
      dataType: 'string',
    });

    await graph.execute(circle!);
    expect(circle?.outputs[0].value).toMatchObject({ kind: 'geometry', pointCount: 12 });
    expect(graph.toJSON().nodes[0]).toMatchObject({
      module: 'cascade.geo.Circle',
      props: { type: 'poly' },
    });
    expect(graph.toJSON().nodes[0]).not.toHaveProperty('params');
  });

  it('accepts both authored input shapes without replacing definition defaults or types', () => {
    const arrayGraph = Graph.fromJSON({
      version: '0.2',
      nodes: [{
        id: 'array-circle',
        module: 'cascade.geo.Circle',
        inputs: [
          { name: 'center' },
          { name: 'radius', value: [4, 2], dataType: 'string' },
          { name: 'divisions', defaultValue: 9 },
        ],
      }],
    });
    const recordGraph = Graph.fromJSON({
      version: '0.2',
      nodes: [{
        id: 'record-circle',
        module: 'cascade.geo.Circle',
        inputs: { radius: [6, 3], divisions: 7 },
      }],
    });

    expect(arrayGraph.getNode('array-circle')?.inputs.map(port => ({
      name: port.name,
      value: port.value,
      defaultValue: port.defaultValue,
      dataType: port.dataType,
    }))).toEqual([
      { name: 'center', value: [0, 0], defaultValue: [0, 0], dataType: 'vec2' },
      { name: 'radius', value: [4, 2], defaultValue: [1, 1], dataType: 'vec2' },
      { name: 'divisions', value: 9, defaultValue: 32, dataType: 'int' },
    ]);
    expect(recordGraph.getNode('record-circle')?.inputs.map(port => [port.name, port.value])).toEqual([
      ['center', [0, 0]],
      ['radius', [6, 3]],
      ['divisions', 7],
    ]);
  });

  it('adapts selectable inputs and named triggers to Studio ports', async () => {
    const graph = new Graph();
    const node = graph.addNode('cascade.test.Interaction', { x: 0, y: 0 });
    const trigger = node.inputs.find(port => port.name === 'fire');
    const mode = node.inputs.find(port => port.name === 'mode');

    expect(trigger?.portType).toBe('trigger');
    expect(mode?.options.choices).toEqual([
      { value: 'first', label: 'first' },
      { value: 'second', label: 'second' },
    ]);
    await graph.execute();
    expect(node.outputs.find(port => port.name === 'selected')?.value).toBeUndefined();

    mode!.value = 'second';
    await trigger?.onTrigger?.('manual');
    expect(node.outputs.find(port => port.name === 'selected')?.value).toBe('second:manual');
  });

  it('round-trips definition props from Studio into the headless runtime', async () => {
    const studio = Graph.fromJSON({
      version: '0.2',
      nodes: [{
        id: 'circle',
        module: 'cascade.geo.Circle',
        inputs: { divisions: 5 },
        props: { type: 'poly' },
      }],
    });
    const document = studio.toJSON();
    expect(document.nodes[0]).toMatchObject({ props: { type: 'poly' } });

    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });
    const graph = await runtime.load(document);
    await graph.run();
    expect(graph.getOutput('circle', 'geometry')).toMatchObject({
      kind: 'geometry',
      pointCount: 5,
    });
    await graph.dispose();
    await runtime.dispose();
  });
  it('hands each instance its own id in Studio', async () => {
    const graph = new Graph();
    const first = graph.addNode('cascade.test.Identity', { x: 0, y: 0 });
    const second = graph.addNode('cascade.test.Identity', { x: 0, y: 100 });

    await graph.execute();

    const idOf = (node: typeof first) => node.outputs.find(port => port.name === 'id')?.value;
    expect(idOf(first)).toBe(first.id);
    expect(idOf(second)).toBe(second.id);
    expect(idOf(first)).not.toBe(idOf(second));
  });

  it('hands each instance its own id in the headless runtime', async () => {
    const runtime = createRuntime({
      host: createNodeRuntimeHost({}),
      nodes: [identityRegistration],
    });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [
        { id: 'logo-1024', module: 'cascade.test.Identity' },
        { id: 'logo-32', module: 'cascade.test.Identity' },
      ],
      connections: [],
    });

    await graph.run();

    expect(graph.getOutput('logo-1024', 'id')).toBe('logo-1024');
    expect(graph.getOutput('logo-32', 'id')).toBe('logo-32');
    await graph.dispose();
    await runtime.dispose();
  });
  it('reports a prop still stored under params, and runs anyway', async () => {
    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{
        id: 'circle',
        module: 'cascade.geo.Circle',
        inputs: { divisions: 5 },
        params: [{ name: 'type', value: 'poly' }],
      }],
      connections: [],
    });

    // The value is lost — that is the fault, not the warning.
    expect(graph.inspect().nodes.find(node => node.id === 'circle')?.props.type)
      .toMatchObject({ value: 'bezier' });
    expect(graph.preflight()).toEqual([expect.objectContaining({
      code: 'runtime/stray-params',
      path: 'circle',
    })]);

    // A warning, so the run still happens. A graph on its defaults runs fine,
    // which is exactly why this needed saying out loud — and, per Marcus on
    // 2026-09-08, why refusing to run is the worse answer: a sketch mid-
    // conversion is a mixed graph all day, and an error there stops the
    // validation you are converting against.
    const result = await graph.run();
    expect(result.status).toBe('completed');
    expect(classifyPreflight(graph.preflight())).toMatchObject({ errors: [] });
    await graph.dispose();
    await runtime.dispose();
  });

  it('stays quiet about a params key naming nothing the definition declares', async () => {
    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{
        id: 'circle',
        module: 'cascade.geo.Circle',
        params: [{ name: 'nodeColor', value: '#fff' }],
      }],
      connections: [],
    });

    expect(graph.preflight()).toEqual([]);
    await graph.dispose();
    await runtime.dispose();
  });
  it('carries a vector prop\'s range through to the parameter', async () => {
    // Marcus's rule is one `vec2` rather than two floats, and two floats could
    // carry a range where the vec2 could not — so following the convention
    // silently cost the Inspector its clamp and its drag step.
    const graph = new Graph();
    const node = graph.addNode('cascade.test.RangedVector', { x: 0, y: 0 });

    expect(node.parameters.find(parameter => parameter.name === 'offset')?.options)
      .toMatchObject({ min: -1, max: 1, step: 0.005 });
    expect(node.parameters.find(parameter => parameter.name === 'size')?.options)
      .toMatchObject({ min: 16, max: 4096, step: 64 });
  });

  it('reports a value stranded under params on an input, not just on a prop', async () => {
    // The first version of this warning checked props alone, which missed the
    // case the conversions produce most: a parameter another node drives must
    // be an `inputs` entry, because a v1 prop cannot be promoted to a pin.
    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{
        id: 'circle',
        module: 'cascade.geo.Circle',
        params: [{ name: 'divisions', value: 5 }],
      }],
      connections: [],
    });

    expect(graph.preflight()).toEqual([expect.objectContaining({
      code: 'runtime/stray-params',
      path: 'circle',
    })]);
    expect(graph.preflight()[0].message).toContain('divisions');
    await graph.dispose();
    await runtime.dispose();
  });
  it('starts a declared default expression running in the headless runtime', async () => {
    const runtime = createRuntime({
      host: createNodeRuntimeHost({}),
      nodes: [selfAnimatingRegistration],
    });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{ id: 'clock', module: 'cascade.test.SelfAnimating' }],
      connections: [],
    });

    graph.setFrame(1);
    await graph.run();
    expect(graph.getOutput('clock', 'time')).toBe(1);

    graph.setFrame(42);
    await graph.run();
    expect(graph.getOutput('clock', 'time')).toBe(42);
    await graph.dispose();
    await runtime.dispose();
  });

  it('lets a stored plain value beat the default expression', async () => {
    // The losing case is the one worth asserting. A default expression is a
    // default: a document that saved a number keeps that number and must not
    // quietly start animating on load, which is the mirror of the dropped-
    // `params` fault.
    const runtime = createRuntime({
      host: createNodeRuntimeHost({}),
      nodes: [selfAnimatingRegistration],
    });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{ id: 'clock', module: 'cascade.test.SelfAnimating', props: { time: 7 } }],
      connections: [],
    });

    graph.setFrame(1);
    await graph.run();
    expect(graph.getOutput('clock', 'time')).toBe(7);

    graph.setFrame(42);
    await graph.run();
    expect(graph.getOutput('clock', 'time')).toBe(7);
    await graph.dispose();
    await runtime.dispose();
  });

  it('lets a stored expression beat the default expression', async () => {
    const runtime = createRuntime({
      host: createNodeRuntimeHost({}),
      nodes: [selfAnimatingRegistration],
    });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{
        id: 'clock',
        module: 'cascade.test.SelfAnimating',
        props: { time: { value: 0, expression: '$F * 2' } },
      }],
      connections: [],
    });

    graph.setFrame(21);
    await graph.run();
    expect(graph.getOutput('clock', 'time')).toBe(42);
    await graph.dispose();
    await runtime.dispose();
  });

  it('gives a freshly dropped Studio node the expression, and a restored one its saved value', async () => {
    const dropped = new Graph();
    const node = dropped.addNode('cascade.test.SelfAnimating', { x: 0, y: 0 });
    await dropped.execute(node);

    // A real expression rather than a hidden fallback: it is on the prop, so
    // the Inspector shows it and it can be deleted like any other.
    expect(node.parm('time')!.expression()).toBe('$F');
    expect(node.isTimeDependent).toBe(true);

    const restored = Graph.fromJSON({
      version: '0.2',
      nodes: [{ id: 'clock', module: 'cascade.test.SelfAnimating', props: { time: 7 } }],
    });
    const saved = restored.getNode('clock')!;
    await restored.execute(saved);

    expect(saved.parm('time')!.expression()).toBeNull();
    expect(saved.rawParameterValue('time')).toBe(7);
    expect(saved.isTimeDependent).toBe(false);
  });
  it('does not reinstate a default expression the author deleted', async () => {
    // Re-declaration is the case that makes the application have to be
    // tracked rather than merely conditional. A definition-v1 node declares
    // its parameters once, in setup — but setup runs again when a module is
    // retargeted or its code is edited, and an author's deletion has to
    // survive that. Declared directly here rather than through a cook,
    // because a cook does not re-declare and a test that went through one
    // passed with the tracking removed, which is how I found it was not
    // testing this at all.
    const graph = new Graph();
    const node = graph.addNode('cascade.test.SelfAnimating', { x: 0, y: 0 });
    await graph.execute(node);
    expect(node.parm('time')!.expression()).toBe('$F');

    node.parm('time')!.deleteExpression();
    expect(node.parm('time')!.expression()).toBeNull();

    // What a retarget or a code edit does.
    node.param('time', 0, { type: 'float', defaultExpression: '$F' });

    expect(node.parm('time')!.expression()).toBeNull();
    expect(node.isTimeDependent).toBe(false);

    const saved = graph.toJSON();
    expect(saved.nodes[0].props).toEqual({ time: 0 });

    const reopened = Graph.fromJSON(saved);
    const reopenedNode = reopened.getNode(node.id)!;
    await reopened.execute(reopenedNode);
    expect(reopenedNode.parm('time')!.expression()).toBeNull();
  });
  it('keeps a select option\'s label, because one of them was a cost warning', async () => {
    // `image-superres.engine` read "Off (pass through) / Local — Real-ESRGAN /
    // Magnific — costs money" as a dynamic node and `off` / `local` /
    // `magnific` after converting. That third label carried the only notice
    // that one engine bills per call: a lost display name is a papercut, a
    // lost cost warning is a bill.
    const graph = new Graph();
    const node = graph.addNode('cascade.test.Controls', { x: 0, y: 0 });

    const engine = node.parameters.find(parameter => parameter.name === 'engine');
    expect(engine?.options.choices).toEqual([
      { value: 'off', label: 'Off (pass through)' },
      { value: 'local', label: 'Local — Real-ESRGAN' },
      { value: 'magnific', label: 'Magnific — costs money' },
      { value: 'later', label: 'Not yet', disabled: true },
    ]);
  });

  it('treats a bare option as its own label, which is what every older definition meant', async () => {
    const graph = new Graph();
    const node = graph.addNode('cascade.test.Controls', { x: 0, y: 0 });

    expect(node.parameters.find(parameter => parameter.name === 'fit')?.options.choices)
      .toEqual([
        { value: 'cover', label: 'cover' },
        { value: 'contain', label: 'contain' },
      ]);
  });

  it('carries a prop\'s action through, so the button survives conversion', async () => {
    // Converting a project's picker node removed the Moment picker button from
    // the node: the Inspector renders one from `parameter.options.action`, and
    // the adapter was not forwarding it. Nothing broke — the panel still opens
    // from the menu and reads the same prop — which is why no test caught it.
    const graph = new Graph();
    const node = graph.addNode('cascade.test.Controls', { x: 0, y: 0 });

    expect(node.parameters.find(parameter => parameter.name === 'moment')?.options.action)
      .toBe('panel:harbour-tides');
    // And a prop that declares none does not grow one.
    expect(node.parameters.find(parameter => parameter.name === 'fit')?.options.action)
      .toBeUndefined();
  });
  it('refuses a props map that is still a list, which is what a botched migration leaves', async () => {
    // `params` was `[{name, value}]` and `props` is `{name: value}`. A
    // migration that changes the key without the shape leaves an array, and
    // `Object.entries` of one gives keys "0", "1" — matching no declared prop.
    //
    // Measured before it was fixed: preflight empty, the prop back at its
    // default, `cascade run` reporting `completed`. `cloud-plots` rendered a
    // whole picture against no moment and was reported as working on the
    // strength of an exit code. This is the fault the stray-`params` warning is
    // blind to, because the value has left the key it watches.
    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });

    await expect(runtime.load({
      version: '0.2',
      nodes: [{
        id: 'circle',
        module: 'cascade.geo.Circle',
        props: [{ name: 'type', value: 'poly' }] as never,
      }],
      connections: [],
    })).rejects.toMatchObject({ code: 'runtime/props-not-a-map' });

    await runtime.dispose();
  });

  it('reports a props name the definition does not declare, and runs anyway', async () => {
    // The other half of a botched move: the value arrived under a name nothing
    // declares. A warning rather than an error, because a prop renamed or
    // removed from a definition leaves its value behind honestly and the graph
    // runs on the defaults.
    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{ id: 'circle', module: 'cascade.geo.Circle', props: { typ: 'poly' } }],
      connections: [],
    });

    expect(graph.preflight()).toEqual([expect.objectContaining({
      code: 'runtime/unknown-props',
      path: 'circle',
    })]);
    expect(graph.preflight()[0].message).toContain('typ');
    expect((await graph.run()).status).toBe('completed');
    expect(classifyPreflight(graph.preflight())).toMatchObject({ errors: [] });
    await graph.dispose();
    await runtime.dispose();
  });

  it('says nothing about a props map that is simply correct', async () => {
    const runtime = createRuntime({ host: createNodeRuntimeHost({}) });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [{ id: 'circle', module: 'cascade.geo.Circle', props: { type: 'poly' } }],
      connections: [],
    });

    expect(graph.preflight()).toEqual([]);
    await graph.dispose();
    await runtime.dispose();
  });
});
