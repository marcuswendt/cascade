import type { KernelOverrides, PixelKernels } from '../../../packages/runtime/src/builtins/image/kernelTypes.js';

/**
 * Studio's libvips: wasm-vips fetched on the first image kernel call, never at
 * boot (5 MB of wasm, 2 MB gzip, ~35 ms to start). Neither the kernels (and
 * the JS kernels they fall back to) nor the library, its loader
 * (wasmVipsLoader.ts) nor its wasm file are in the first-paint bundle: this
 * file is a thin proxy, and everything behind it is a dynamic import that Vite
 * emits as its own chunk. Any failure (not installed, no WebAssembly, offline,
 * blocked) leaves the JS kernels answering.
 */
let implementation: Promise<KernelOverrides> | undefined;
const kernels = () => (implementation ??= Promise.all([import('./wasmKernels.js'), import('./wasmVipsLoader.js')])
  .then(([module, loader]) => module.createWasmKernels(loader.loadWasmVips)));

/** One proxied kernel: the same signature, answered by the lazily loaded implementation. */
const lazy = <K extends 'resample' | 'transform' | 'blur' | 'feather' | 'composite'>(name: K): PixelKernels[K] =>
  (async (...args: unknown[]) => ((await kernels())[name] as (...call: unknown[]) => unknown)(...args)) as PixelKernels[K];

export const wasmKernels: KernelOverrides = {
  backend: 'wasm-vips',
  resample: lazy('resample'),
  transform: lazy('transform'),
  blur: lazy('blur'),
  feather: lazy('feather'),
  composite: lazy('composite'),
};
