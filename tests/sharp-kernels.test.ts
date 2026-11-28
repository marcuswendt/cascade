/**
 * The libvips kernels (sharp) against the JS reference kernels. The JS kernels
 * are the reference and the goldens (image-golden.test.ts) stay on them; libvips
 * is the fast path of the headless host and may differ by the filter, the blend
 * arithmetic and the edge handling. The cases and the tolerance per node are in
 * `kernelCases.ts`, shared with the wasm-vips backend's test.
 */
import { describe, expect, it } from 'vitest';
import { jsKernels } from '../packages/runtime/src/builtins/image/kernelsJs.js';
import { createSharpKernels } from '../src/cli/sharpKernels.js';
import { CASES, H, W, base, composite, diff, layer, ramp, transform, type Kernels } from './kernelCases.js';

const sharp = await import('sharp').then((module) => module.default).catch(() => null);
const native = createSharpKernels(async () => {
  if (!sharp) throw new Error('sharp unavailable');
  return sharp;
});

describe.skipIf(!sharp)('libvips kernels against the JS reference', () => {
  it('reports itself as libvips', () => {
    expect(native.backend).toBe('libvips');
  });

  for (const [name, tolerance, run] of CASES) {
    it(`${name}: within the stated tolerance`, async () => {
      const result = diff(await run(jsKernels), await run(native as Kernels));
      if (process.env.CASCADE_KERNEL_REPORT) console.log(`${name}: max ${result.max}, mean ${result.mean.toFixed(3)}, share>2 ${(100 * result.share).toFixed(3)}%`);
      if (tolerance.max !== null) expect(result.max).toBeLessThanOrEqual(tolerance.max);
      expect(result.mean).toBeLessThanOrEqual(tolerance.mean);
      expect(result.share).toBeLessThanOrEqual(tolerance.share);
    });
  }

  it('Transform lines up at any frame size (the window origin is rounded, not floored)', async () => {
    for (const [w, h] of [[333, 251], [400, 300], [257, 199], [500, 375], [361, 270]] as const) {
      const frame = await jsKernels.resample(base, w, h);
      const result = diff(await jsKernels.transform(frame, transform() as never), await native.transform!(frame, transform() as never));
      expect(result.mean, `${w}x${h}`).toBeLessThanOrEqual(2);
    }
  });

  it('Transform edges: only a border differs, the interior agrees', async () => {
    const [a, b] = [await jsKernels.transform(base, transform({ rotation: 0, scale: [1, 1], translate: [0, 0] })), await native.transform!(base, transform({ rotation: 0, scale: [1, 1], translate: [0, 0] }) as never)];
    // Identity transform: pixels inside a 2 px border are the source's own.
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) for (let c = 0; c < 4; c++) expect(Math.abs(a.data[(y * W + x) * 4 + c]! - b.data[(y * W + x) * 4 + c]!)).toBeLessThanOrEqual(1);
  });
});

describe('the JS fallback', () => {
  const missing = createSharpKernels(async () => {
    throw new Error('no libvips binary on this platform');
  });

  it('answers every kernel from the JS reference when sharp cannot load', async () => {
    expect(await missing.resample!(base, 100, 80)).toEqual(await jsKernels.resample(base, 100, 80));
    expect(await missing.blur!(base, { method: 'box', radius: 4, wrapEdges: false })).toEqual(await jsKernels.blur(base, { method: 'box', radius: 4, wrapEdges: false }));
    expect(await missing.composite!(base, layer, null, composite())).toEqual(await jsKernels.composite(base, layer, null, composite()));
    expect(await missing.transform!(base, transform() as never)).toEqual(await jsKernels.transform(base, transform() as never));
  });

  it.skipIf(!sharp)('sends what libvips cannot match to the JS kernels: wrapped edges, masks, nearest, translucent bases', async () => {
    const wrapped = { method: 'box', radius: 6, wrapEdges: true };
    expect(await native.blur!(base, wrapped)).toEqual(await jsKernels.blur(base, wrapped));
    const nearest = transform({ filter: 'nearest' }) as never;
    expect(await native.transform!(base, nearest)).toEqual(await jsKernels.transform(base, nearest));
    expect(await native.composite!(base, layer, layer, composite())).toEqual(await jsKernels.composite(base, layer, layer, composite()));
    expect(await native.composite!(ramp, layer, null, composite())).toEqual(await jsKernels.composite(ramp, layer, null, composite()));
  });
});
