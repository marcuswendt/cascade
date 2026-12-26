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

  it('smooth a solid and hollow it out', async () => {
    const graph = new Graph();
    const types = ['Box', 'MeshToVolume', 'VolumeSmooth', 'VolumeReshape', 'VolumeToMesh'];
    const [, volume, smooth, shell, mesh] = types.map((type, i) => graph.addNode(`cascade.geo.${type}`, { x: 0, y: i * 100 }));
    volume.inputs.find((port) => port.name === 'divisions')!.value = 24;
    smooth.inputs.find((port) => port.name === 'radius')!.value = 0.2;
    shell.inputs.find((port) => port.name === 'thickness')!.value = 0.15;
    shell.updateProp('operation', 'shell');
    for (let i = 1; i < types.length; i += 1) graph.connect(graph.nodes[i - 1].outputs[0], graph.nodes[i].inputs[0]);
    await graph.execute();

    const { solid, parts, volume: size } = analyseMesh(mesh.outputs[0].value);
    expect(solid).toBe(true);
    expect(parts.map((part) => part.cavity).sort()).toEqual([false, true]);
    // A sharp cube would leave 1 - 0.7 cubed; round corners take a little off.
    expect(size!).toBeGreaterThan(0.5);
    expect(size!).toBeLessThan(1 - 0.7 ** 3);
  });
});
