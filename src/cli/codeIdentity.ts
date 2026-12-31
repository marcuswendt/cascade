import fs from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import type { Metafile } from 'esbuild';

/**
 * What a cache key holds for a node's code: its compiled bundle without the
 * source map (a comment or a type edited is the same code), and the version of
 * every package the bundle leaves outside, as Node finds it from `output`.
 * A package changed without a new version, and what a package itself depends
 * on, are not seen.
 */
export async function codeIdentity(bundle: string, metafile: Metafile, output: string): Promise<string> {
  const names = new Set<string>();
  for (const built of Object.values(metafile.outputs))
    for (const { path: name, external } of built.imports)
      if (external && !isBuiltin(name) && !/^(?:[./#]|\w+:)/.test(name)) names.add(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'));
  const versions = await Promise.all([...names].sort().map(async (name) => `${name}@${await versionFrom(path.dirname(output), name)}`));
  return [bundle.replace(/\n\/\/# sourceMappingURL=[^\n]*\n?$/, '\n'), ...versions].join('\n');
}

/** The version in the nearest `node_modules/<name>`, walking up as Node does. */
async function versionFrom(directory: string, name: string): Promise<string> {
  const file = path.join(directory, 'node_modules', name, 'package.json');
  const text = await fs.readFile(file, 'utf8').catch(() => null);
  if (text !== null) return String(JSON.parse(text).version ?? 'none');
  const parent = path.dirname(directory);
  return parent === directory ? 'missing' : versionFrom(parent, name);
}
