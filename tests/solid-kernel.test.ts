/** The Manifold wrapper alone: what it reports back, and that it leaves nothing behind. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SolidMesh } from '../packages/runtime/src/geometry/solidKernel.js';
import { createManifoldKernel } from '../src/nodes/geo/manifoldKernel.js';

/** The wasm memories started in this file: their size is the kernel's exact footprint, which process memory is not. */
const memories: WebAssembly.Memory[] = [];
const { instantiate } = WebAssembly;
beforeAll(() => {
  WebAssembly.instantiate = (async (...args: Parameters<typeof instantiate>) => {
    const started = await instantiate(...args) as unknown as { instance?: WebAssembly.Instance };
    const instance = started.instance ?? started as unknown as WebAssembly.Instance;
    memories.push(...Object.values(instance.exports).filter((value) => value instanceof WebAssembly.Memory));
    return started;
  }) as typeof instantiate;
});
afterAll(() => { WebAssembly.instantiate = instantiate; });

const CUBE = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
/** Its six faces are numbered from `first`. */
function cube(at: number, size: number, first: number): SolidMesh {
  return {
    vertices: Float64Array.from({ length: 24 }, (_, i) => at + ((Math.floor(i / 3) >> (i % 3)) & 1) * size),
    triangles: Uint32Array.from(CUBE.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!])),
    faces: Uint32Array.from({ length: 12 }, (_, i) => first + (i >> 1)),
  };
}
function volume({ vertices: v, triangles }: SolidMesh): number {
  let sum = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => v.subarray(triangles[t + k]! * 3, triangles[t + k]! * 3 + 3)) as [Float64Array, Float64Array, Float64Array];
    sum += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  return sum;
}

describe('solid kernel', () => {
  it('reports the face behind every triangle', async () => {
    const cut = await createManifoldKernel().combine('subtract', [cube(0, 2, 7)], [cube(1, 2, 40)]);
    expect(volume(cut)).toBeCloseTo(7, 12);
    expect(cut.faces.length).toBe(cut.triangles.length / 3);
    expect([...new Set(cut.faces)].sort((a, b) => a - b), 'all of A, and the three walls of B that face into it').toEqual([7, 8, 9, 10, 11, 12, 40, 42, 44]);
  });

  it('keeps double precision', async () => {
    const third = 1 / 3;
    const both = await createManifoldKernel().combine('intersect', [cube(0, 1, 0)], [cube(third, 1, 6)]);
    expect(Math.min(...both.vertices)).toBe(third);
  });

  it('keeps every edge of a concave polygon and stays inside it', async () => {
    const [triangles] = await createManifoldKernel().triangulate([[[0, 0], [2, 0], [4, 0], [4, 4], [2, 1], [0, 4]]]);
    expect(triangles).toHaveLength(4);
  });

  it('holds its memory flat over repeated calls and failures', async () => {
    const before = memories.length;
    const kernel = createManifoldKernel();
    const cutters = Array.from({ length: 40 }, (_, i) => cube(-1.9 + i * 0.05, 1.93, 6 + i * 6));
    const good = () => kernel.combine('subtract', [cube(0, 2, 0)], cutters);
    // Two cubes numbered alike: the result is read back as one mesh, which makes two more solids.
    const flush = () => kernel.combine('union', [cube(0, 1, 0)], [cube(0, 1, 0)]);
    // An open mesh after a good one: the kernel refuses it with one solid already made.
    const open = { ...cube(1, 2, 6), triangles: cube(1, 2, 6).triangles.slice(3), faces: new Uint32Array(11) };
    const bad = () => expect(kernel.combine('union', [cube(0, 2, 0)], [open])).rejects.toThrow(/solid-kernel.*manifold/i);
    for (let i = 0; i < 20; i += 1) { await good(); await flush(); await bad(); }
    const [memory] = memories.slice(before);
    const settled = memory!.buffer.byteLength;
    for (let i = 0; i < 400; i += 1) { await good(); await flush(); await bad(); }
    expect(memory!.buffer.byteLength).toBe(settled);

    // The control: the same work without the deletes does grow, so the measurement can fail.
    // They are held, because the binding frees some dropped solids at garbage collection.
    const held: unknown[] = [];
    const leaks = createManifoldKernel(async () => {
      const manifold = await (await import('manifold-3d')).default();
      manifold.setup();
      Object.getPrototypeOf(manifold.Manifold.cube()).delete = function () { held.push(this); };
      return manifold;
    });
    for (let i = 0; i < 420; i += 1) await leaks.combine('subtract', [cube(0, 2, 0)], cutters);
    expect(memories[memories.length - 1]!.buffer.byteLength).toBeGreaterThan(settled * 2);
  }, 60_000);

  it('says so when it cannot start, and tries again', async () => {
    let tries = 0;
    const kernel = createManifoldKernel(async () => {
      if (tries++ === 0) throw new Error('offline');
      const manifold = await (await import('manifold-3d')).default();
      manifold.setup();
      return manifold;
    });
    await expect(kernel.combine('union', [cube(0, 1, 0)], [])).rejects.toThrow('could not start: offline');
    expect(volume(await kernel.combine('union', [cube(0, 1, 0)], []))).toBeCloseTo(1, 12);
  });
});
