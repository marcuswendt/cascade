/** Combined volumes mesh into closed solids, with the kernel Studio and the CLI use. */
import { beforeAll, describe, expect, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { analyseMesh, boxGeometry, combineVolumes, meshToVolume, requireSolid, sphereGeometry, volumeToMesh } from '../packages/runtime/src/geometry/index.js';
import { solidKernel } from '../src/nodes/geo/manifoldKernel.js';

describe('combined volumes as meshes', () => {
  const box = meshToVolume(boxGeometry({ size: [1.6, 1.2, 1.2] }), { divisions: 64 });
  const ball = meshToVolume(sphereGeometry({ radius: [0.6, 0.6, 0.6], center: [0.55, 0.6, 0.35], rows: 65, columns: 128 }), { divisions: 48 });

  for (const operation of ['union', 'intersect', 'subtract'] as const)
    it(`${operation}: one closed solid, hard and soft`, async () => {
      const sizes: number[] = [];
      for (const blend of [0, 0.3]) {
        const { volume, parts, winding } = requireSolid(await volumeToMesh(solidKernel, combineVolumes(box, ball, { operation, blend })), 'The result');
        expect(winding).toBe('outward');
        expect(parts.length).toBe(1);
        sizes.push(volume!);
      }
      // A soft union fills the join. The others lose a little more at the edge.
      expect(Math.sign(sizes[1]! - sizes[0]!)).toBe(operation === 'union' ? 1 : -1);
    });
});

describe('VolumeCombine in Studio', () => {
  beforeAll(async () => {
    await initializeNodeLibraries();
  });

  it('joins two solids softly', async () => {
    const graph = new Graph();
    const add = (type: string, y: number) => graph.addNode(`cascade.geo.${type}`, { x: 0, y });
    const [box, ball, a, b, combine, mesh] = ['Box', 'Sphere', 'MeshToVolume', 'MeshToVolume', 'VolumeCombine', 'VolumeToMesh'].map((type, i) => add(type, i * 100));
    ball.inputs.find((port) => port.name === 'center')!.value = [0.5, 0.5, 0.5];
    for (const volume of [a, b]) volume.inputs.find((port) => port.name === 'divisions')!.value = 24;
    combine.inputs.find((port) => port.name === 'blend')!.value = 0.2;
    graph.connect(box.outputs[0], a.inputs[0]);
    graph.connect(ball.outputs[0], b.inputs[0]);
    graph.connect(a.outputs[0], combine.inputs.find((port) => port.name === 'a')!);
    graph.connect(b.outputs[0], combine.inputs.find((port) => port.name === 'b')!);
    graph.connect(combine.outputs[0], mesh.inputs[0]);
    await graph.execute();
    const { solid, parts } = analyseMesh(mesh.outputs[0].value);
    expect([solid, parts.length]).toEqual([true, 1]);
  });
});
