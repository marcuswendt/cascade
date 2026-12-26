/**
 * What a static export needs to cook solids. A graph without a node that needs the kernel
 * gets nothing. With one, Manifold ships as two files of its own beside the
 * bundles, and the browser fetches them when the first such node cooks.
 */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Plugin } from 'esbuild';
import type { CascadeDocument } from '../../packages/contracts/src/index.js';
import { builtinNodeRegistration } from '../../packages/runtime/src/builtins/index.js';
import { moduleId } from './projectRuntime.js';

/** Built-in nodes that call `assets.solids`. */
const SOLID_KERNEL_NODES = new Set(['cascade.geo.Boolean', 'cascade.geo.VolumeToMesh']);
export const SOLID_KERNEL_FILES = ['manifold.js', 'manifold.wasm'] as const;

export interface SolidExport {
  /** Import line for the bundle that cooks the graph; it binds `solidKernel`. */
  readonly source: string;
  readonly plugin: Plugin;
  readonly files: readonly { readonly name: string; readonly data: Uint8Array }[];
}

const shipped = (name: string) => fs.readFile(createRequire(import.meta.url).resolve(`manifold-3d/${name}`));

/** Is this file of a site the kernel itself: its name, at the top level, and its bytes exactly? */
export async function isSolidKernelFile(name: string, file: string): Promise<boolean> {
  return (SOLID_KERNEL_FILES as readonly string[]).includes(name) && (await fs.readFile(file)).equals(await shipped(name));
}

/** `entry` is the built or source `player/solids` module. */
export async function solidExport(document: CascadeDocument, entry: string): Promise<SolidExport | undefined> {
  const needed = document.nodes.some((node) => SOLID_KERNEL_NODES.has(builtinNodeRegistration(moduleId(node as never))?.moduleId ?? ''));
  if (!needed) return undefined;
  return {
    source: `import { solidKernel } from ${JSON.stringify(entry)};`,
    plugin: { name: 'cascade-solid-kernel', setup(builder) {
      // Only the kernel wrapper's own import: a project that imports manifold-3d itself is resolved as before.
      builder.onResolve({ filter: /^manifold-3d$/ }, ({ importer }) =>
        (/[\\/](?:manifoldKernel\.ts|player[\\/]solids\.js)$/.test(importer) ? { path: './manifold.js', external: true } : undefined));
    } },
    files: await Promise.all(SOLID_KERNEL_FILES.map(async (name) => ({ name, data: await shipped(name) }))),
  };
}
