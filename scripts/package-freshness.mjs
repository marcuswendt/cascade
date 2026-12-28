/**
 * Whether a build is newer than the package sources it came from, by mtime.
 * `build.mjs` skips the package build on it, and `verify.mjs` stops on it when
 * dist/ holds an older package build than the sources.
 */
import fs from 'node:fs';
import { join } from 'node:path';

const PACKAGES = ['contracts', 'runtime', 'kit'];

/** Newest (or oldest) mtime under a path, directories included, so a deleted
 *  source file still counts as a change (its directory's mtime moves). */
export function mtimes(path, pick) {
  if (!fs.existsSync(path)) return null;
  const stat = fs.statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let found = pick === 'newest' ? stat.mtimeMs : null;
  for (const entry of fs.readdirSync(path)) {
    const value = mtimes(join(path, entry), pick);
    if (value === null) continue;
    if (found === null || (pick === 'newest' ? value > found : value < found)) found = value;
  }
  return found;
}

/**
 * The packages whose build in `folder(name)` is missing or older than their
 * last source change. Inputs are src/, package.json and tsconfig*.json; the
 * build's time is its oldest file, since each build empties its folder first.
 */
export function stalePackages(root, folder) {
  return PACKAGES.filter((name) => {
    const dir = join(root, 'packages', name);
    const built = mtimes(folder(name), 'oldest');
    if (built === null) return true;
    const inputs = [join(dir, 'src'), join(dir, 'package.json'), ...fs.readdirSync(dir).filter((file) => /^tsconfig.*\.json$/.test(file)).map((file) => join(dir, file))];
    return !inputs.every((input) => (mtimes(input, 'newest') ?? 0) < built);
  });
}

/** What to do about package copies in dist/ older than their sources, or null when they are current. */
export function staleDistMessage(root) {
  const stale = stalePackages(root, (name) => join(root, 'dist', name));
  if (!stale.length) return null;
  return `${stale.map((name) => `dist/${name}`).join(', ')} missing or older than the sources in packages/: run \`npm run build:cli\`, then verify again`;
}
