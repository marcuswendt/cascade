/** MeshToVolume and VolumeToMesh in Studio's own runtime, with the kernel Studio hands over. */
import { beforeAll, describe, expect, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { analyseMesh } from '../packages/runtime/src/geometry/index.js';

describe('the volume nodes in Studio', () => {
  beforeAll(async () => {
    await initializeNodeLibraries();
  });

  it('turn a solid into a volume and back, grown with round corners', async () => {
    const graph = new Graph();
    const box = graph.addNode('cascade.geo.Box', { x: 0, y: 0 });
    const volume = graph.addNode('cascade.geo.MeshToVolume', { x: 0, y: 100 });
    const mesh = graph.addNode('cascade.geo.VolumeToMesh', { x: 0, y: 200 });
    volume.inputs.find((port) => port.name === 'divisions')!.value = 20;
    volume.inputs.find((port) => port.name === 'padding')!.value = 5;
    mesh.inputs.find((port) => port.name === 'isovalue')!.value = 0.1;
    graph.connect(box.outputs[0], volume.inputs[0]);
    graph.connect(volume.outputs[0], mesh.inputs[0]);
    await graph.execute();

    expect(volume.outputs[0].value).toMatchObject({ primitiveCount: 1, volumes: [{ class: 'distance', size: [30, 30, 30] }] });
    // A unit cube grown by 0.1: slabs on 6 faces, quarter cylinders on 12 edges, a sphere shared by 8 corners.
    const { solid, volume: size } = analyseMesh(mesh.outputs[0].value);
    expect(solid).toBe(true);
    expect(Math.abs(size! - (1 + 0.6 + 0.03 * Math.PI + (0.004 / 3) * Math.PI))).toBeLessThan(0.01);
  });
});
