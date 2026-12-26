/** Reshaped and smoothed volumes still mesh into closed solids, with the kernel Studio and the CLI use. */
import { describe, expect, it } from 'vitest';
import { createVolume, type Geometry, type Volume } from '../packages/contracts/src/index.js';
import { boxGeometry, meshToVolume, requireSolid, sphereGeometry, volumeToMesh } from '../packages/runtime/src/geometry/index.js';
import { reshapeVolume, smoothVolume } from '../packages/runtime/src/geometry/reshapeVolume.js';
import { solidKernel } from '../src/nodes/geo/manifoldKernel.js';

async function measure(geometry: Geometry) {
  const mesh = await volumeToMesh(solidKernel, geometry);
  const { volume, parts, winding } = requireSolid(mesh, 'The result');
  expect(winding).toBe('outward');
  return { volume: volume!, parts: parts.length, cavities: parts.filter(({ cavity }) => cavity).length };
}
/** The same volume with each sample changed by its place in the grid. */
const changed = (geometry: Geometry, change: (value: number, at: [number, number, number]) => number): Geometry => {
  const volume: Volume = geometry.volumes![0]!;
  const [a, b] = volume.size;
  const data = volume.data.map((value, i) => {
    const cell = [i % a, Math.floor(i / a) % b, Math.floor(i / a / b)];
    return change(value, cell.map((index, axis) => volume.origin[axis]! + index * volume.voxelSize) as [number, number, number]);
  });
  return { ...geometry, volumes: [createVolume({ ...volume, data })] };
};

describe('reshaped volumes as meshes', () => {
  it('hollows a sphere into a wall with one cavity', async () => {
    const ball = meshToVolume(sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 }), { divisions: 48 });
    const { volume, parts, cavities } = await measure(reshapeVolume(ball, { operation: 'shell', thickness: 0.2, side: 'inside' }));
    expect([parts, cavities]).toEqual([2, 1]);
    expect(Math.abs(volume / ((4 / 3) * Math.PI * (1 - 0.8 ** 3)) - 1)).toBeLessThan(0.02);
  });

  it('fills a gap between two boxes', async () => {
    const block = meshToVolume(boxGeometry({ size: [2, 1, 1] }), { divisions: 40, padding: 4 });
    // A slot 0.2 wide right through the middle leaves two boxes.
    const split = changed(block, (value, [x]) => Math.max(value, 0.1 - Math.abs(x)));
    expect((await measure(split)).parts).toBe(2);
    const filled = await measure(reshapeVolume(split, { operation: 'close', distance: 0.2 }));
    expect(filled.parts).toBe(1);
    expect(Math.abs(filled.volume / 2 - 1)).toBeLessThan(0.04);
  });

  it('smooths a hollow bend without ripples', () => {
    const block = meshToVolume(boxGeometry({ size: [2, 1, 1] }), { divisions: 64, padding: 8 });
    // A ball sunk in the top, so that a sharp hollow ring runs round it.
    const joined = changed(block, (value, [x, y, z]) => Math.min(value, Math.hypot(x - 0.2, y - 0.5, z - 0.1) - 0.4));
    const { data, size: [a, b], voxelSize } = smoothVolume(joined, { radius: 0.3 }).volumes![0]!;
    let ripple = 0;
    data.forEach((value, at) => {
      if (Math.abs(value) > voxelSize) return;
      for (const step of [1, a, a * b])
        ripple = Math.max(ripple, Math.abs(data[at - 2 * step]! - 4 * data[at - step]! + 6 * value - 4 * data[at + step]! + data[at + 2 * step]!) / 16 / voxelSize);
    });
    expect(ripple).toBeLessThan(0.04);
  });

  it('smooths a noisy sphere into one closed solid', async () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const ball = meshToVolume(sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 }), { divisions: 40, padding: 6 });
    const noisy = changed(ball, (value) => value + (random() - 0.5) * 0.15);
    const smooth = await measure(smoothVolume(noisy, { radius: 0.3 }));
    expect(smooth.parts).toBe(1);
    expect(Math.abs(smooth.volume / ((4 / 3) * Math.PI) - 1)).toBeLessThan(0.05);
  });
});
