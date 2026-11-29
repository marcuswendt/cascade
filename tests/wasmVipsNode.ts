import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Vips } from '../src/nodes/definition/wasmKernels.js';

/** wasm-vips's node build, for tests: its node entry is not in the exports map by path, so resolve the package root and import the file. */
export async function loadVipsInNode(): Promise<Vips> {
  const root = createRequire(import.meta.url).resolve('wasm-vips/vips.wasm').replace(/vips\.wasm$/, '');
  const factory = (await import(/* @vite-ignore */ pathToFileURL(`${root}vips-node.mjs`).href)).default;
  // Under Bun the libvips thread workers need a shim entry, or the first evaluation never returns (wasmVipsWorker.mjs).
  const workerEntry = process.versions.bun ? { mainScriptUrlOrBlob: fileURLToPath(new URL('./wasmVipsWorker.mjs', import.meta.url)) } : {};
  return factory({ dynamicLibraries: [], ...workerEntry });
}
