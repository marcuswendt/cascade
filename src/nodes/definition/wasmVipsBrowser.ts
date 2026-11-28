import type { KernelOverrides, PixelKernels } from '../../../packages/runtime/src/builtins/image/kernelTypes.js';
import type { Vips } from './wasmKernels.js';

/**
 * Studio's libvips: wasm-vips fetched on the first image kernel call, never at
 * boot (5 MB of wasm, 2 MB gzip, ~35 ms to start). Neither the kernels (and
 * the JS kernels they fall back to) nor the library nor its wasm file are in
 * the first-paint bundle: this file is a thin proxy, and everything behind it
 * is a dynamic import that Vite emits as its own chunk. Any failure (no
 * WebAssembly, offline, blocked) leaves the JS kernels answering.
 */
export const isolatedForSharedMemory = (scope: { crossOriginIsolated?: boolean } = globalThis): boolean => scope.crossOriginIsolated === true;

async function startWasmVips(): Promise<Vips> {
  if (typeof WebAssembly === 'undefined') throw new Error('WebAssembly is not available');
  // wasm-vips runs libvips on pthread workers over shared memory. In a page that is not cross-origin isolated
  // (COOP same-origin + COEP require-corp) its worker start throws and the factory promise never settles,
  // which would hang every kernel call instead of falling back: refuse here so the JS kernels answer.
  if (!isolatedForSharedMemory()) throw new Error('wasm-vips needs a cross-origin isolated page (SharedArrayBuffer)');
  const [{ default: factory }, { default: wasmUrl }] = await Promise.all([import('wasm-vips'), import('wasm-vips/vips.wasm?url')]);
  // No heif / jxl / resvg side modules: Cascade decodes images in the browser itself.
  return factory({ dynamicLibraries: [], locateFile: (name: string) => (name.endsWith('vips.wasm') ? wasmUrl : name) });
}

/** Says once, in the console, which kernels this page cooks on and why. */
async function loadWasmVips(): Promise<Vips> {
  try {
    const vips = await startWasmVips();
    console.info('[Kernels] wasm-vips (libvips in WebAssembly)');
    return vips;
  } catch (error) {
    console.info(`[Kernels] JS kernels (slower): ${error instanceof Error ? error.message : error}`);
    throw error;
  }
}

let implementation: Promise<KernelOverrides> | undefined;
const kernels = () => (implementation ??= import('./wasmKernels.js').then((module) => module.createWasmKernels(loadWasmVips)));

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
