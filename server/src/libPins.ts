/**
 * Versioned project libraries (brand derivatives, FIELD-Pulse plan 17 Dec 2026).
 *
 * A project library is a folder `lib/<name>/` that nodes import by relative
 * path. Its version is `lib/<name>/lib.json` `{ "version": N }` (1 without
 * one). An older version lives frozen in `lib/<name>@N/`. The rules mirror
 * node pins (server/src/nodeVersions.ts):
 *
 * - An import into `lib/<name>@N/...` resolves to `lib/<name>@N/` when that
 *   folder exists, else to `lib/<name>/` when it declares version N, else fails.
 * - A derivative's `libs` pins (`{ "pulse-stages": 1 }`) apply to the unpinned
 *   `lib/<name>/` imports of files inside the derivative folder.
 *
 * One esbuild plugin applies them, so the Studio compile, the CLI compile and
 * the export builds read a pin the same way.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import { derivativeOfGraph } from './derivatives.js';

const LIB_FILE = 'lib.json';

/** The declared version of `<root>/lib/<name>/` (1 without lib.json), or null when it does not exist. */
export function libVersion(root: string, name: string): number | null {
  const folder = path.join(root, 'lib', name);
  if (!fs.existsSync(folder)) return null;
  const file = path.join(folder, LIB_FILE);
  if (!fs.existsSync(file)) return 1;
  let version: unknown;
  try { version = JSON.parse(fs.readFileSync(file, 'utf8')).version; } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (version === undefined) return 1;
  if (!Number.isInteger(version) || (version as number) < 1) throw new Error(`${file}: "version" must be a whole number of at least 1`);
  return version as number;
}

/**
 * Where an import target inside `<root>/lib/` really lives, after pins.
 * `target` is absolute and need not exist (no extension); anything outside
 * `<root>/lib/` comes back unchanged. `pins` are the importer's derivative pins.
 */
export function resolveLibTarget(root: string, target: string, pins: Readonly<Record<string, number>> = {}): string {
  const libs = path.join(path.resolve(root), 'lib');
  const relative = path.relative(libs, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return target;
  const [folder, ...rest] = relative.split(path.sep);
  const match = /^(.+?)(?:@(\d+))?$/.exec(folder!)!;
  const name = match[1]!;
  const version = match[2] !== undefined ? Number(match[2]) : pins[name];
  if (version === undefined) return target;
  const frozen = path.join(libs, `${name}@${version}`);
  if (fs.existsSync(frozen)) return path.join(frozen, ...rest);
  const current = libVersion(root, name);
  if (current === version) return path.join(libs, name, ...rest);
  const have = frozenLibVersions(libs, name);
  if (current !== null) have.push(current);
  throw new Error(`lib/${name}@${version} is pinned, and there is no version ${version} of lib/${name}: `
    + (have.length ? `it has ${[...new Set(have)].sort((a, b) => a - b).map((n) => `@${n}`).join(', ')}` : `lib/${name}/ does not exist`)
    + `. Freeze the old version into lib/${name}@${version}/ or change the pin.`);
}

function frozenLibVersions(libs: string, name: string): number[] {
  let entries: string[] = [];
  try { entries = fs.readdirSync(libs); } catch { return []; }
  return entries
    .map((entry) => /^(.+)@(\d+)$/.exec(entry))
    .filter((found): found is RegExpExecArray => !!found && found[1] === name)
    .map((found) => Number(found[2]));
}

/** The lib pins that apply to imports made by `importer`: its derivative's, or none. */
function libPinsOf(root: string, importer: string): Readonly<Record<string, number>> {
  if (!importer || !path.isAbsolute(importer)) return {};
  try { return derivativeOfGraph(root, importer)?.libs ?? {}; } catch { return {}; }
}

/**
 * The esbuild plugin: relative, absolute and bare `lib/...` imports that land
 * in `<root>/lib/` resolve through the pins. Put it before other resolvers;
 * the rewritten path goes back through them (confinement still applies).
 */
export function libPinsPlugin(root: string): Plugin {
  const top = path.resolve(root);
  return {
    name: 'cascade-lib-pins',
    setup(build) {
      build.onResolve({ filter: /(?:^|\/)lib\// }, async (args) => {
        const bare = args.path.startsWith('lib/');
        if (!bare && !args.path.startsWith('.') && !path.isAbsolute(args.path)) return undefined;
        const target = bare ? path.join(top, args.path) : path.resolve(args.resolveDir || top, args.path);
        let mapped: string;
        try { mapped = resolveLibTarget(top, target, libPinsOf(top, args.importer)); } catch (error) {
          return { errors: [{ text: error instanceof Error ? error.message : String(error) }] };
        }
        if (mapped === target && !bare) return undefined;
        return build.resolve(mapped, { importer: args.importer, resolveDir: args.resolveDir || top, kind: args.kind, pluginData: args.pluginData });
      });
    },
  };
}
