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

export class NodeVersionError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

/** Project-relative folder of `moduleName` (a folder name, `pulse-volume@2`, no `project.`). */
export function nodeModuleDir(root: string, moduleName: string, versionOf: VersionOf): string {
  const { name, version } = parseModuleVersion(moduleName);
  if (version === null) return path.join('nodes', moduleName);
  const frozen = path.join('nodes', moduleName);
  if (fs.existsSync(path.join(root, frozen, 'index.ts'))) {
    const declared = versionOf(path.join(root, frozen, 'index.ts'));
    if (declared !== undefined && declared !== version)
      throw new NodeVersionError(VERSION_MISMATCH, `${frozen}/index.ts declares version ${declared}, not ${version}`);
    return frozen;
  }
  const current = path.join('nodes', name);
  const currentFile = path.join(root, current, 'index.ts');
  const currentVersion = fs.existsSync(currentFile) ? (versionOf(currentFile) ?? 1) : null;
  if (currentVersion === version) return current;
  const have = [...frozenVersions(root, name), ...(currentVersion === null ? [] : [currentVersion])].sort((a, b) => a - b);
  throw new NodeVersionError(MISSING_VERSION, `project.${moduleName} is pinned, and there is no version ${version} of project.${name}: `
    + (have.length ? `it has ${have.map((n) => `@${n}`).join(', ')}${currentVersion === null ? '' : ` (current @${currentVersion})`}` : `nodes/${name}/ does not exist`)
    + `. Freeze the old version into nodes/${moduleName}/ or change the pin.`);
}

function frozenVersions(root: string, name: string): number[] {
  let entries: string[] = [];
  try { entries = fs.readdirSync(path.join(root, 'nodes')); } catch { return []; }
  return entries
    .map((entry) => parseModuleVersion(entry))
    .filter((entry) => entry.name === name && entry.version !== null && fs.existsSync(path.join(root, 'nodes', `${name}@${entry.version}`, 'index.ts')))
    .map((entry) => entry.version as number);
}
