/**
 * `cascade check` and `validate`: refuse a graph that uses a node from an
 * optional library (audio, anim, video) its project has not declared in
 * `cascade.json` `libraries`. Standard libraries are always on.
 */
import fs from 'node:fs/promises';
import { projectRootOf } from '../../server/src/derivatives.js';
import path from 'node:path';
import { parseDeclaredLibraries, undeclaredLibraryErrors } from '../../packages/runtime/src/libraries.js';

async function declaredLibraries(root: string): Promise<string[]> {
  let raw: string;
  try { raw = await fs.readFile(path.join(root, 'cascade.json'), 'utf8'); }
  catch { return []; }
  let manifest: any;
  try { manifest = JSON.parse(raw); }
  catch { return []; }
  return parseDeclaredLibraries(manifest?.libraries);
}

/** Throws one error naming every undeclared optional library the graph uses. */
export async function assertLibrariesDeclared(file: string, document: any): Promise<void> {
  const nodes = Array.isArray(document?.nodes) ? document.nodes : [];
  const used = nodes
    .map((node: any) => ({ id: typeof node?.id === 'string' ? node.id : undefined, module: typeof node?.module === 'string' ? node.module : typeof node?.type === 'string' ? node.type : '' }))
    .filter((node: { module: string }) => node.module.startsWith('cascade.'));
  if (!used.length) return;
  const errors = undeclaredLibraryErrors(used, await declaredLibraries(projectRootOf(path.resolve(file))));
  if (errors.length) throw new Error(errors.join('\n'));
}
