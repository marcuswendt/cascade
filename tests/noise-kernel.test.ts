/**
 * Noise stays the pixels it always was: the band kernel is byte-identical to
 * the original per-pixel loop (kept here as the reference, on fixtures/simplex2d.ts), in
 * one band or many, and a fixed render has a hash golden. With the built
 * runtime, the worker path is held to the same hash on 0, 2 and 8 workers.
 */
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Planar } from '../packages/runtime/src/builtins/image/planar';
import { createNoise2D } from './fixtures/simplex2d';
import { type NoiseProps, noiseBand } from '../packages/runtime/src/builtins/image/noiseKernel';
import { splitBands } from '../packages/runtime/src/kernels/pool';

/** The loop `executeNoise` ran before the kernel, unchanged. */
function reference(props: NoiseProps, width: number, height: number): Uint8ClampedArray {
  let rng = props.seed;
  const noise2D = createNoise2D(() => {
    rng = (rng * 9301 + 49297) % 233280;
    return rng / 233280;
  });
  const buffer = Planar.grayscale(width, height);
  const gray = buffer.channels[0]!;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = 0;
      let amplitude = 1;
      let frequency = props.scale;
      let maxValue = 0;
      for (let i = 0; i < props.iterations; i++) {
        value += noise2D(x * frequency, y * frequency) * amplitude;
        maxValue += amplitude;
        amplitude *= 0.5;
        frequency *= 2;
      }
      gray[y * width + x] = (value / maxValue + 1) * 0.5;
    }
  }
  return buffer.toPixels().data;
}

const sha = (data: Uint8ClampedArray) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);

const CASES: [NoiseProps, number, number][] = [
  [{ seed: 0, scale: 0.01, iterations: 4 }, 128, 96],
  [{ seed: 7, scale: 0.9, iterations: 8 }, 61, 37],
  [{ seed: 10000, scale: 0.001, iterations: 1 }, 33, 71],
  [{ seed: 3, scale: 0.01, iterations: 6 }, 257, 193],
];

describe('Noise band kernel', () => {
  it('matches the original loop byte for byte', () => {
    for (const [props, width, height] of CASES) {
      const bytes = noiseBand({ props, width, height, y0: 0, y1: height }).data;
      expect(Buffer.from(bytes).equals(Buffer.from(reference(props, width, height))), JSON.stringify(props)).toBe(true);
    }
  });

  it('is the same image in any bands (odd heights included)', () => {
    for (const [props, width, height] of CASES) {
      const whole = noiseBand({ props, width, height, y0: 0, y1: height }).data;
      for (const parts of [2, 3, 8, height]) {
        const joined = new Uint8ClampedArray(width * height * 4);
        for (const [y0, y1] of splitBands(height, parts)) joined.set(noiseBand({ props, width, height, y0, y1 }).data, y0 * width * 4);
        expect(Buffer.from(joined).equals(Buffer.from(whole)), `${width}x${height} in ${parts}`).toBe(true);
      }
    }
  });

  it('is grey, opaque and follows the seed', () => {
    const a = noiseBand({ props: { seed: 1, scale: 0.05, iterations: 3 }, width: 16, height: 16, y0: 0, y1: 16 }).data;
    const b = noiseBand({ props: { seed: 2, scale: 0.05, iterations: 3 }, width: 16, height: 16, y0: 0, y1: 16 }).data;
    for (let i = 0; i < a.length; i += 4) {
      expect(a[i]).toBe(a[i + 1]);
      expect(a[i]).toBe(a[i + 2]);
      expect(a[i + 3]).toBe(255);
    }
    expect(sha(a)).not.toBe(sha(b));
  });

  it('hash golden: 257x193, seed 3, scale 0.01, 6 octaves', () => {
    const [props, width, height] = CASES[3]!;
    expect(sha(noiseBand({ props, width, height, y0: 0, y1: height }).data)).toBe('421912d7b22d8546');
  });
});

const builtDir = path.resolve(__dirname, '../packages/runtime/dist/builtins/image');
const built = fs.existsSync(path.join(builtDir, 'generators.js')) && fs.existsSync(path.resolve(__dirname, '../packages/runtime/dist/kernels/kernelWorker.js'));

describe.skipIf(!built)('Noise on worker threads (built runtime)', () => {
  it('saves the same pixels in thread and on 2 and 8 workers', async () => {
    const generators = await import(pathToFileURL(path.join(builtDir, 'generators.js')).href);
    const pool = await import(pathToFileURL(path.resolve(__dirname, '../packages/runtime/dist/kernels/pool.js')).href);
    const saved = process.env.CASCADE_KERNEL_WORKERS;
    const [props, width, height] = [{ seed: 5, scale: 0.02, iterations: 5 }, 1280, 811] as const;
    const hashes: string[] = [];
    try {
      for (const count of ['0', '2', '8']) {
        process.env.CASCADE_KERNEL_WORKERS = count;
        let written: Uint8ClampedArray | null = null;
        const context = {
          nodeId: 'n',
          props: { ...props, resolution: [width, height] },
          signal: { aborted: false },
          outputs: { image: { set() {} } },
          capabilities: { assets: { write: async () => ({ path: 'x' }), keepImage: async (pixels: { data: Uint8ClampedArray }) => { written = pixels.data; return { path: 'x' }; } } },
        };
        await generators.executeNoise(context);
        hashes.push(sha(written!));
      }
    } finally {
      if (saved === undefined) delete process.env.CASCADE_KERNEL_WORKERS;
      else process.env.CASCADE_KERNEL_WORKERS = saved;
      await pool.shutdownKernelPool();
    }
    expect(new Set(hashes).size).toBe(1);
    expect(hashes[0]).toBe(sha(noiseBand({ props, width, height, y0: 0, y1: height }).data));
  }, 60_000);
});
