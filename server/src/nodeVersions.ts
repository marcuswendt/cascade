/**
 * Which folder a pinned project module lives in (the pin itself:
 * packages/runtime/src/nodeVersions.ts). Shared by the server, which compiles
 * modules for Studio, and the CLI, which loads them for check and run.
 *
 * `<name>` is the current version, `nodes/<name>/`, unchanged. `<name>@N` is
 * `nodes/<name>@N/` when that frozen copy exists, else `nodes/<name>/` when its
 * definition says `version: N` (1 when it says nothing), else an error naming
 * the versions there are: a pin is deliberate, so it never falls back.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MISSING_VERSION, VERSION_MISMATCH, parseModuleVersion } from '@cascade/runtime/node-versions';

/** A module's declared `version`, or undefined when it has none or no definition. */
export type VersionOf = (file: string) => number | undefined;

class NodeVersionError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

/**
 * Folder of `moduleName` (a folder name, `pulse-volume@2`, no `project.`):
 * project-relative, or absolute when it comes from an imported node source.
 * `layers` are node folders searched in order (a derivative's `nodes/` before the
 * project's, server/src/derivatives.ts; imported sources' after both,
 * server/src/nodeSources.ts); the first that has the module, or for a
 * pin that version of it, wins. A missing module names the last project layer.
 */
export function nodeModuleDir(root: string, moduleName: string, versionOf: VersionOf, layers: readonly string[] = ['nodes']): string {
  const { name, version } = parseModuleVersion(moduleName);
  if (version === null) {
    const found = layers.find((layer) => fs.existsSync(path.resolve(root, layer, moduleName, 'index.ts')));
    return path.join(found ?? homeLayer(layers), moduleName);
  }
  const have: number[] = [];
  let current: number | null = null;
  for (const layer of layers) {
    const frozen = path.join(layer, moduleName);
    if (fs.existsSync(path.resolve(root, frozen, 'index.ts'))) {
      const declared = versionOf(path.resolve(root, frozen, 'index.ts'));
      if (declared !== undefined && declared !== version)
        throw new NodeVersionError(VERSION_MISMATCH, `${frozen}/index.ts declares version ${declared}, not ${version}`);
      return frozen;
    }
    const here = path.join(layer, name);
    const hereFile = path.resolve(root, here, 'index.ts');
    const hereVersion = fs.existsSync(hereFile) ? (versionOf(hereFile) ?? 1) : null;
    if (hereVersion === version) return here;
    have.push(...frozenVersions(root, layer, name));
    if (hereVersion !== null) { have.push(hereVersion); current ??= hereVersion; }
  }
  const sorted = [...new Set(have)].sort((a, b) => a - b);
  const home = homeLayer(layers);
  throw new NodeVersionError(MISSING_VERSION, `project.${moduleName} is pinned, and there is no version ${version} of project.${name}: `
    + (sorted.length ? `it has ${sorted.map((n) => `@${n}`).join(', ')}${current === null ? '' : ` (current @${current})`}` : `${home}/${name}/ does not exist`)
    + `. Freeze the old version into ${home}/${moduleName}/ or change the pin.`);
}

/** The last project layer (imported ones are absolute): where a missing module belongs. */
function homeLayer(layers: readonly string[]): string {
  return [...layers].reverse().find((layer) => !path.isAbsolute(layer)) ?? layers[layers.length - 1];
}

function frozenVersions(root: string, layer: string, name: string): number[] {
  let entries: string[] = [];
  try { entries = fs.readdirSync(path.resolve(root, layer)); } catch { return []; }
  return entries
    .map((entry) => parseModuleVersion(entry))
    .filter((entry) => entry.name === name && entry.version !== null && fs.existsSync(path.resolve(root, layer, `${name}@${entry.version}`, 'index.ts')))
    .map((entry) => entry.version as number);
}
