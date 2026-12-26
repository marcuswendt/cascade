/** Points and converted volumes mesh into closed solids. */
import { beforeAll, describe, expect, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { analyseMesh, convertVolume, meshToVolume, requireSolid, sphereGeometry, volumeToMesh } from '../packages/runtime/src/geometry/index.js';

describe('converted volumes as meshes', () => {
  it('a solid survives the way to density and back', () => {
    const ball = meshToVolume(sphereGeometry({ rows: 33, columns: 64 }), { divisions: 48 });
    const fog = convertVolume(ball, { to: 'density' });
    const [first, middle, last] = [ball, fog, convertVolume(fog, { to: 'distance' })].map((volume) => requireSolid(volumeToMesh(volume), 'The result').volume!);
    expect(middle / first).toBeCloseTo(1, 2);
    expect(last / first).toBeCloseTo(1, 2);
  });
});

describe('PointsToVolume and ConvertVolume in Studio', () => {
  beforeAll(async () => {
    await initializeNodeLibraries();
  });

  it('melts the points of a box into one solid, through density', async () => {
    const graph = new Graph();
    const types = ['Box', 'PointsToVolume', 'ConvertVolume', 'ConvertVolume', 'VolumeToMesh'];
    const nodes = types.map((type, i) => graph.addNode(`cascade.geo.${type}`, { x: 0, y: i * 100 }));
    const set = (node: (typeof nodes)[number], name: string, value: unknown) => { node.inputs.find((port) => port.name === name)!.value = value; };
    set(nodes[1], 'radius', 0.45);
    set(nodes[1], 'blend', 0.4);
    set(nodes[1], 'divisions', 32);
    nodes[3].updateProp('to', 'distance');
    for (let i = 1; i < nodes.length; i += 1) graph.connect(nodes[i - 1].outputs[0], nodes[i].inputs.find((port) => port.name === 'geometry')!);
    await graph.execute();
    expect((nodes[2].outputs[0].value as any).volumes[0].class).toBe('density');
    expect((nodes[3].outputs[0].value as any).volumes[0].class).toBe('distance');
    const { solid, parts } = analyseMesh(nodes[4].outputs[0].value as any);
    expect([solid, parts.length]).toEqual([true, 1]);
  });
});
