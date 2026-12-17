/**
 * The browser's wasm-vips kernels against the JS reference kernels, run in
 * node on wasm-vips's node build (the same libvips, the same calibration as
 * the headless sharp kernels, so the same stated tolerances: `kernelCases.ts`).
 * Plus the fallback: when the module cannot load, the JS kernels answer.
 */
import { describe, expect, it } from 'vitest';
import { jsKernels } from '../packages/runtime/src/builtins/image/kernelsJs.js';
import { createWasmKernels } from '../src/nodes/definition/wasmKernels.js';
import { isolatedForSharedMemory, startWasmVips, WASM_VIPS_INSTALL_HINT, wasmVipsUrl } from '../src/nodes/definition/wasmVipsBrowser.js';
import { CASES, H, W, base, composite, diff, layer, ramp, transform, type Kernels } from './kernelCases.js';
import { loadVipsInNode } from './wasmVipsNode.js';

let loads = 0;
const wasm = createWasmKernels(() => { loads++; return loadVipsInNode(); });

describe('wasm-vips kernels against the JS reference', () => {
  it('reports itself as wasm-vips and loads the module once', async () => {
    expect(wasm.backend).toBe('wasm-vips');
    await wasm.blur!(base, { method: 'gaussian', radius: 6, wrapEdges: false });
    await wasm.blur!(base, { method: 'gaussian', radius: 6, wrapEdges: false });
    expect(loads).toBe(1);
    // Not the fallback in disguise: libvips's blur is not the JS box blur, bit for bit.
    expect(await wasm.blur!(base, { method: 'gaussian', radius: 6, wrapEdges: false })).not.toEqual(await jsKernels.blur(base, { method: 'gaussian', radius: 6, wrapEdges: false }));
  });

  for (const [name, tolerance, run] of CASES) {
    it(`${name}: within the stated tolerance`, async () => {
      const result = diff(await run(jsKernels), await run(wasm as Kernels));
      if (process.env.CASCADE_KERNEL_REPORT) console.log(`wasm ${name}: max ${result.max}, mean ${result.mean.toFixed(3)}, share>2 ${(100 * result.share).toFixed(3)}%`);
      if (tolerance.max !== null) expect(result.max).toBeLessThanOrEqual(tolerance.max);
      expect(result.mean).toBeLessThanOrEqual(tolerance.mean);
      expect(result.share).toBeLessThanOrEqual(tolerance.share);
    });
  }

  it('Transform edges: only a border differs, the interior agrees', async () => {
    const identity = transform({ rotation: 0, scale: [1, 1], translate: [0, 0] }) as never;
    const [a, b] = [await jsKernels.transform(base, identity), await wasm.transform!(base, identity)];
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) for (let c = 0; c < 4; c++) expect(Math.abs(a.data[(y * W + x) * 4 + c]! - b.data[(y * W + x) * 4 + c]!)).toBeLessThanOrEqual(1);
  });

  it('sends what libvips cannot match to the JS kernels: wrapped edges, masks, nearest, translucent bases', async () => {
    const wrapped = { method: 'box', radius: 6, wrapEdges: true };
    expect(await wasm.blur!(base, wrapped)).toEqual(await jsKernels.blur(base, wrapped));
    const nearest = transform({ filter: 'nearest' }) as never;
    expect(await wasm.transform!(base, nearest)).toEqual(await jsKernels.transform(base, nearest));
    expect(await wasm.composite!(base, layer, layer, composite())).toEqual(await jsKernels.composite(base, layer, layer, composite()));
    expect(await wasm.composite!(ramp, layer, null, composite())).toEqual(await jsKernels.composite(ramp, layer, null, composite()));
  });
});

describe('freeing libvips images (the browser build throws on a second delete)', () => {
  it('deletes each image once, on the translucent paths that keep a helper result again', async () => {
    const vips = await loadVipsInNode();
    const proto = vips.Image.prototype as unknown as { delete: () => void };
    const original = proto.delete;
    const seen = new WeakSet<object>();
    proto.delete = function (this: object) {
      if (seen.has(this)) throw new Error('Image instance already deleted');
      seen.add(this);
      return original.call(this);
    };
    try {
      const guarded = createWasmKernels(async () => vips);
      await guarded.resample!(ramp, 100, 80);
      await guarded.resample!(ramp, 900, 700);
      await guarded.transform!(ramp, transform({ rotation: 20 }) as never);
      await guarded.composite!(base, ramp, null, composite({ blendMode: 'normal', opacity: 0.6 }));
    } finally {
      proto.delete = original;
    }
  });
});

describe('the isolation guard in the browser loader', () => {
  it('only lets wasm-vips load in a cross-origin isolated page (otherwise its worker start never settles)', () => {
    expect(isolatedForSharedMemory({ crossOriginIsolated: true })).toBe(true);
    expect(isolatedForSharedMemory({ crossOriginIsolated: false })).toBe(false);
    expect(isolatedForSharedMemory({})).toBe(false);
  });

  it('loads wasm-vips from /vendor/wasm-vips/ and, when it is not there, says how to install it', async () => {
    expect(wasmVipsUrl()).toMatch(/\/vendor\/wasm-vips\/vips-es6\.js$/);
    const scope = globalThis as { crossOriginIsolated?: boolean };
    const previous = scope.crossOriginIsolated;
    scope.crossOriginIsolated = true;
    try {
      // Under vitest the URL is file:///vendor/..., which is not there: the same as a server without the package.
      await expect(startWasmVips()).rejects.toThrow(WASM_VIPS_INSTALL_HINT);
    } finally {
      if (previous === undefined) delete scope.crossOriginIsolated;
      else scope.crossOriginIsolated = previous;
    }
    expect(WASM_VIPS_INSTALL_HINT).toBe('wasm-vips not installed: run npm install wasm-vips@0.0.19');
  });
});

describe('the JS fallback in the browser backend', () => {
  it('answers every kernel from the JS reference when the module fails to load, and asks only once', async () => {
    let attempts = 0;
    const missing = createWasmKernels(async () => { attempts++; throw new Error('wasm blocked'); });
    expect(await missing.resample!(base, 100, 80)).toEqual(await jsKernels.resample(base, 100, 80));
    expect(await missing.blur!(base, { method: 'box', radius: 4, wrapEdges: false })).toEqual(await jsKernels.blur(base, { method: 'box', radius: 4, wrapEdges: false }));
    expect(await missing.composite!(base, layer, null, composite())).toEqual(await jsKernels.composite(base, layer, null, composite()));
    expect(await missing.transform!(base, transform() as never)).toEqual(await jsKernels.transform(base, transform() as never));
    expect(await missing.feather!(base, { radius: 6, target: 'color' })).toEqual(await jsKernels.feather(base, { radius: 6, target: 'color' }));
    expect(attempts).toBe(1);
  });

  it('does not touch the module until a kernel runs', () => {
    let touched = false;
    createWasmKernels(async () => { touched = true; throw new Error('never'); });
    expect(touched).toBe(false);
  });
});
