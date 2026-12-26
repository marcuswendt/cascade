/** VolumeToMesh: always a closed solid, close to the surface it came from. */
import { describe, expect, it } from 'vitest';
import { createGeometry, createVolume, PRIMITIVE_KINDS, type Geometry, type Volume } from '../packages/contracts/src/index.js';
import {
  boxGeometry, mergeGeometries, meshToVolume, requireSolid, setGroup, sphereGeometry, torusGeometry, transform3DMatrix, transformGeometry3D, volumeToMesh,
  type VolumeToMeshOptions,
} from '../packages/runtime/src/geometry/index.js';
import { solidKernel } from '../src/nodes/geo/manifoldKernel.js';

type V3 = [number, number, number];
const cook = (geometry: Geometry, options?: VolumeToMeshOptions) => volumeToMesh(solidKernel, geometry, options);

function holding(...volumes: Volume[]): Geometry {
  return createGeometry({
    pointCount: 0,
    point: { P: { storage: 'f64', size: 3, data: new Float64Array(0) } },
    topology: {
      vertexPoints: new Int32Array(0),
      offsets: new Int32Array(volumes.length + 1),
      kinds: new Uint8Array(volumes.length).fill(PRIMITIVE_KINDS.indexOf('volume')),
      closed: new Uint8Array(volumes.length),
    },
    volumes,
  });
}
/** A grid of unit voxels from a function of the sample's place. */
function grid(size: V3, value: (x: number, y: number, z: number) => number, parts: Partial<Volume> = {}): Volume {
  const data = new Float32Array(size[0] * size[1] * size[2]);
  for (let at = 0; at < data.length; at += 1)
    data[at] = value(at % size[0], Math.floor(at / size[0]) % size[1], Math.floor(at / size[0] / size[1]));
  return createVolume({ name: 'grid', class: 'distance', size, origin: [0, 0, 0], voxelSize: 1, data, ...parts });
}
const points = (geometry: Geometry): V3[] => {
  const { data } = geometry.point.P as { data: Float64Array };
  return Array.from({ length: geometry.pointCount }, (_, i) => Array.from(data.subarray(i * 3, i * 3 + 3)) as V3);
};
/** Refuses anything but an outward solid; a hole through it lowers the Euler number by 2. */
function measure(geometry: Geometry) {
  const { volume, parts, bounds, winding } = requireSolid(geometry, 'The result');
  expect(geometry.topology.kinds.every((kind) => kind === PRIMITIVE_KINDS.indexOf('poly'))).toBe(true);
  expect(winding).toBe('outward');
  expect(volume).toBeGreaterThan(0);
  return { volume: volume!, parts: parts.length, bounds: bounds!, genus: parts.length - (geometry.pointCount - geometry.primitiveCount / 2) / 2 };
}
const worst = (geometry: Geometry, distance: (at: V3) => number): number =>
  points(geometry).reduce((most, at) => Math.max(most, Math.abs(distance(at))), 0);

describe('VolumeToMesh', () => {
  it('gives a sphere and a torus back', async () => {
    const sphere = await cook(meshToVolume(sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 }), { divisions: 64 }));
    const ball = measure(sphere);
    expect([ball.parts, ball.genus]).toEqual([1, 0]);
    expect(Math.abs(ball.volume / (4 / 3 * Math.PI) - 1)).toBeLessThan(0.005);
    expect(worst(sphere, (at) => Math.hypot(...at) - 1)).toBeLessThan(0.1 * 2 / 64);

    const source = torusGeometry({ rows: 48, columns: 96 });
    const ring = measure(await cook(meshToVolume(source, { divisions: 64 })));
    expect([ring.parts, ring.genus]).toEqual([1, 1]);
    expect(Math.abs(ring.volume / measure(source).volume - 1)).toBeLessThan(0.005);
  });

  it('keeps the flat sides of a box that lie between samples', async () => {
    const mesh = await cook(meshToVolume(boxGeometry({ size: [2, 1, 0.6] }), { divisions: 40 }));
    const { volume, bounds } = measure(mesh);
    [1, 0.5, 0.3].forEach((half, axis) => {
      expect(bounds.max[axis]).toBeCloseTo(half, 6);
      expect(bounds.min[axis]).toBeCloseTo(-half, 6);
    });
    // Only the edges are cut, by less than a voxel.
    expect(volume).toBeGreaterThan(1.2 * 0.98);
    expect(volume).toBeLessThan(1.2 + 1e-6);
  });

  it('stays closed where samples equal the isovalue', async () => {
    // Faces, edges and corners of the octahedron and the cube all run through samples.
    const middle = (x: number) => Math.abs(x - 5);
    const octahedron = measure(await cook(holding(grid([11, 11, 11], (x, y, z) => middle(x) + middle(y) + middle(z) - 3))));
    expect(octahedron.genus).toBe(0);
    const cube = measure(await cook(holding(grid([11, 11, 11], (x, y, z) => Math.max(middle(x), middle(y), middle(z)) - 3))));
    expect(cube.bounds.max).toEqual([8, 8, 8]);
    // Whole regions at the isovalue are outside.
    const plateau = await cook(holding(grid([9, 9, 9], (x, y, z) => (x === 4 && y === 4 && z === 4 ? 1 : 0.5), { class: 'density' })));
    expect(measure(plateau).parts).toBe(1);
    expect((await cook(holding(grid([5, 5, 5], () => 0)))).primitiveCount).toBe(0);
  });

  it('follows a turned grid and winds a mirrored one outwards', async () => {
    const source = meshToVolume(boxGeometry({ size: [2, 1, 0.6], center: [3, 0, 0] }), { divisions: 20 });
    const plain = measure(await cook(source));
    const turn = transform3DMatrix({ rotate: [20, 50, 70], translate: [1, 2, 3] });
    const turned = measure(await cook(transformGeometry3D(source, turn)));
    expect(turned.volume).toBeCloseTo(plain.volume, 6);
    const direct = requireSolid(transformGeometry3D(boxGeometry({ size: [2, 1, 0.6], center: [3, 0, 0] }), turn), 'The box');
    turned.bounds.max.forEach((value, axis) => expect(Math.abs(value - direct.bounds!.max[axis]!)).toBeLessThan(0.1));

    const mirrored = measure(await cook(transformGeometry3D(source, transform3DMatrix({ scale: [-1, 1, 1] }))));
    expect(mirrored.volume).toBeCloseTo(plain.volume, 6);
    expect(mirrored.bounds.min[0]).toBeCloseTo(-4, 6);
  });

  it('meshes the volume it is asked for and passes the rest through', async () => {
    const ball = (name: string) => meshToVolume(sphereGeometry({ radius: [1, 1, 1] }), { divisions: 12, name });
    const box = setGroup(boxGeometry({ size: [1, 1, 1] }), 'primitive', 'kept', new Uint8Array(6).fill(1));
    const source = mergeGeometries([ball('one'), box, ball('two')]);
    const mesh = await cook(source, { name: 'two' });
    expect(mesh.volumes).toEqual([source.volumes![0]]);
    expect(mesh.volumes![0]!.data).toBe(source.volumes![0]!.data);
    expect(Array.from(mesh.topology.kinds.slice(0, 7))).toEqual(Array.from(source.topology.kinds.slice(0, 7)));
    expect(points(mesh).slice(0, box.pointCount)).toEqual(points(box));
    const { kept } = mesh.primitiveGroups;
    expect(kept!.reduce((sum, member) => sum + member, 0)).toBe(6);
    expect(Array.from(kept!.slice(0, 8))).toEqual([0, 1, 1, 1, 1, 1, 1, 0]);

    const every = await cook(source);
    expect(every.volumes ?? []).toEqual([]);
    expect(measure(every).parts).toBe(3);
    await expect(cook(source, { name: 'three' })).rejects.toThrow(/"three".*"one", "two"/);
    expect(await cook(box)).toBe(box);
  });

  it('meshes density above its own isovalue', async () => {
    const source = meshToVolume(sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 }), { divisions: 48, output: 'density' });
    const mesh = await cook(source, { isovalue: 99 });
    expect(worst(mesh, (at) => Math.hypot(...at) - 1)).toBeLessThan(0.1 * 2 / 48);
    expect(measure(await cook(source, { fogIsovalue: 0.8 })).volume).toBeLessThan(measure(mesh).volume);
  });

  it('grows with the isovalue of a distance', async () => {
    const source = meshToVolume(sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 }), { divisions: 40, padding: 6 });
    expect(worst(await cook(source, { isovalue: 0.2 }), (at) => Math.hypot(...at) - 1.2)).toBeLessThan(0.35 * 2 / 40);
  });

  it('closes flat where the grid cuts the surface', async () => {
    const half = await cook(holding(grid([20, 20, 10], (x, y, z) => Math.hypot(x - 9.5, y - 9.5, z) - 6)));
    const { bounds, genus } = measure(half);
    expect(genus).toBe(0);
    expect(bounds.min[2]).toBeCloseTo(-0.5, 12);
    // All inside: the grid's own box, and a single slice of samples is a slab.
    const full = measure(await cook(holding(grid([4, 5, 6], () => -1))));
    expect([full.bounds.min, full.bounds.max]).toEqual([[-0.5, -0.5, -0.5], [3.5, 4.5, 5.5]]);
    const slab = measure(await cook(holding(grid([8, 8, 1], () => -1))));
    expect([slab.bounds.min[2], slab.bounds.max[2]]).toEqual([-0.5, 0.5]);
  });

  it('is watertight on noise, whole-numbered noise included', async () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (const value of [() => random() - 0.5, () => random() - 0.2, () => Math.floor(random() * 3) - 1, () => (random() < 0.5 ? -1e-30 : 1e30)]) {
      const { parts } = measure(await cook(holding(grid([24, 23, 22], value))));
      expect(parts).toBeGreaterThan(0);
    }
  });

  it('stays solid far from the origin and when tiny', async () => {
    const value = (x: number, y: number, z: number) => Math.hypot(x - 7.3, y - 7.1, z - 6.9) - 4;
    const plain = measure(await cook(holding(grid([15, 15, 15], value)))).volume;
    for (const parts of [{ origin: [1e6, -2e6, 3e6] as V3 }, { voxelSize: 1e-6 }]) {
      const { voxelSize = 1 } = parts as { voxelSize?: number };
      const { volume } = measure(await cook(holding(grid([15, 15, 15], value, parts))));
      expect(Math.abs(volume / voxelSize ** 3 / plain - 1)).toBeLessThan(1e-6);
    }
  });

  it('gives an empty 3D geometry when nothing reaches the isovalue', async () => {
    const empty = await cook(meshToVolume(boxGeometry({ size: [1, 1, 1] }), { divisions: 8 }), { isovalue: -5 });
    expect([empty.pointCount, empty.primitiveCount, empty.point.P!.size, empty.volumes ?? []]).toEqual([0, 0, 3, []]);
  });
});
