/** The materials example cooks and opens in Studio, and an Attribute node can set a material too. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeAll, expect, it } from 'vitest';

import { openProjectGraph } from '@/cli/projectRuntime';
import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import type { Geometry } from '../packages/contracts/src/index.js';
import { materialWriter } from '../packages/runtime/src/geometry/gpu/materials';
import { setMaterial } from '../packages/runtime/src/geometry/setMaterial';
import { cube } from './fixtures/viewport-gpu-shapes';

const file = fileURLToPath(new URL('../doc/examples/materials.cascade', import.meta.url));
type Saved = { nodes: { id: string; module: string; props?: object; inputs?: object[] }[]; connections: [[string, number, string], [string, number, string]][] };
const example = (): Saved => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The example, its shiny sphere made so by an Attribute node. */
function withAttribute(): Saved {
  const graph = example();
  const shiny = graph.nodes.find(({ id }) => id === 'shiny')!;
  Object.assign(shiny, { module: 'cascade.geo.Attribute', props: { attributeName: 'rough', attributeClass: 'primitive' }, inputs: [{ name: 'value', defaultValue: 0.2 }] });
  return graph;
}

async function roughOfRow(graph: Saved): Promise<number[]> {
  const opened = await openProjectGraph(file, graph as never);
  try {
    const row = (await opened.cook('row', { frame: 1 })).outputs.get('row')?.get('geometry') as Geometry;
    const { data } = row.primitive.rough!;
    return [0, 1, 2, 3].map((ball) => Math.round(Number(data[(ball * row.primitiveCount) / 4]) * 100) / 100);
  } finally {
    await opened.dispose();
  }
}

beforeAll(initializeNodeLibraries);

it('carries each material, by Material or by Attribute, through Transform and Merge', async () => {
  expect(await roughOfRow(example())).toEqual([1, 0.25, 0.35, 1]);
  expect(await roughOfRow(withAttribute())).toEqual([1, 0.2, 0.35, 1]);
});

it.each([['Material', example], ['Attribute', withAttribute]])('opens in Studio with every wire: %s', (_, make) => {
  const saved = make();
  const graph = Graph.fromJSON(saved as never);
  graph.restoreConnections();
  expect(graph.nodes.map(({ id }) => id).sort()).toEqual(saved.nodes.map(({ id }) => id).sort());
  const port = (node: string, id: string, side: 'inputs' | 'outputs') => graph.nodes.find((one) => one.id === node)![side].find((one) => one.id === id)!.name;
  expect(graph.connections.map(({ from, to }) => `${from.nodeId}.${port(from.nodeId, from.portId, 'outputs')}>${to.nodeId}.${port(to.nodeId, to.portId, 'inputs')}`).sort())
    .toEqual(saved.connections.map(([from, to]) => `${from[0]}.${from[2]}>${to[0]}.${to[2]}`).sort());
});

it('gives the card, on its defaults, the material it draws geometry without one in', () => {
  const made = setMaterial(cube(), { rough: 1, metallic: 0, glow: [0, 0, 0] });
  const writer = materialWriter(made, 1)!;
  writer.write(0, 0);
  // `made` in drawFaces.ts before any material is read.
  expect([...writer.data]).toEqual([0, 0, 0, 0xffff]);
});
