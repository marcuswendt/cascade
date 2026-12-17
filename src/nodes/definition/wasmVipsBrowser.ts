import type { KernelOverrides, PixelKernels } from '../../../packages/runtime/src/builtins/image/kernelTypes.js';
import type VipsFactory from 'wasm-vips';
import type { Vips } from './wasmKernels.js';

/**
 * Studio's libvips: wasm-vips fetched on the first image kernel call, never at
 * boot (5 MB of wasm, 2 MB gzip, ~35 ms to start). Neither the kernels (and
 * the JS kernels they fall back to) nor the library nor its wasm file are in
 * the first-paint bundle: this file is a thin proxy, and everything behind it
 * is a dynamic import that Vite emits as its own chunk. Any failure (no
 * WebAssembly, offline, blocked) leaves the JS kernels answering.
 *
 * wasm-vips is an optional peer, not part of @field/cascade: the Studio server
 * finds it at serve time (server/src/vendorAssets.ts, project, install or
 * global node_modules) and serves its lib/ under /vendor/wasm-vips/, and a
 * `--studio` export copies it in when it is installed. Without it the JS
 * kernels answer and the console says how to install it.
 */
export const WASM_VIPS_INSTALL_HINT = 'wasm-vips not installed: run npm install wasm-vips@0.0.19';

/** Where the server mounts wasm-vips's lib/. Relative to this module in a build (dist/assets/ -> /vendor/), absolute under the Vite dev server. */
export function wasmVipsUrl(): string {
  return new URL(import.meta.env?.DEV ? '/vendor/wasm-vips/vips-es6.js' : '../vendor/wasm-vips/vips-es6.js', import.meta.url).href;
}

export const isolatedForSharedMemory = (scope: { crossOriginIsolated?: boolean } = globalThis): boolean => scope.crossOriginIsolated === true;

export async function startWasmVips(): Promise<Vips> {
  if (typeof WebAssembly === 'undefined') throw new Error('WebAssembly is not available');
  // wasm-vips runs libvips on pthread workers over shared memory. In a page that is not cross-origin isolated
  // (COOP same-origin + COEP require-corp) its worker start throws and the factory promise never settles,
  // which would hang every kernel call instead of falling back: refuse here so the JS kernels answer.
  if (!isolatedForSharedMemory()) throw new Error('wasm-vips needs a cross-origin isolated page (SharedArrayBuffer)');
  const url = wasmVipsUrl();
  let factory: typeof VipsFactory;
  try {
    ({ default: factory } = (await import(/* @vite-ignore */ url)) as { default: typeof VipsFactory });
  } catch {
    throw new Error(WASM_VIPS_INSTALL_HINT);
  }
  if (typeof factory !== 'function') throw new Error(WASM_VIPS_INSTALL_HINT);
  // No heif / jxl / resvg side modules: Cascade decodes images in the browser itself. The wasm and the
  // pthread worker are found beside vips-es6.js.
  return factory({ dynamicLibraries: [], locateFile: (name: string) => new URL(name, url).href });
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
