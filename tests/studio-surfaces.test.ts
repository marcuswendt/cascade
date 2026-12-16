import { expect, it, vi } from 'vitest';
import { keepStudioSurface, loadStudioPixels, studioImagePixels } from '../src/nodes/definition/studioImages.js';
import { keepOnGpu } from '../src/nodes/definition/studioTextures.js';

const surface = () => ({
  width: 1, height: 1, url: () => '', present: () => {}, release: vi.fn(),
  read: vi.fn(async () => ({ width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 4]) })),
});

it('reads a kept texture back once, and only when asked', async () => {
  const held = surface();
  const path = keepStudioSurface(held, 'lazy.png');
  expect(studioImagePixels(path)).toBeUndefined();
  expect(held.read).not.toHaveBeenCalled();
  const [a, b] = await Promise.all([loadStudioPixels(path), loadStudioPixels(path)]);
  expect([...a!.data]).toEqual([1, 2, 3, 4]);
  expect(b).toBe(a);
  expect(held.read).toHaveBeenCalledTimes(1);
});

it('releases the oldest texture when a node passes its three', () => {
  const held = [surface(), surface(), surface(), surface()];
  held.forEach((each) => keepStudioSurface(each, 'life.png'));
  expect(held.map((each) => each.release.mock.calls.length)).toEqual([1, 0, 0, 0]);
});

it('declines a texture it cannot copy, so the caller reads it back', async () => {
  expect(await keepOnGpu({} as GPUDevice, { format: 'rgba16float' } as GPUTexture)).toBeNull();
});
