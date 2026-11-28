/**
 * A project node imports `cascade` or `@field/cascade-kit`, and the project has
 * not installed them. Node's own error ("Cannot find package 'cascade' imported
 * from .../.cascade-cache/nodes/X.mjs") names a cache file and no remedy, which
 * is how an agent ends up reading the cache directory. Say what to run instead.
 */
import path from 'node:path';

/** The package name in Node's "Cannot find package" / "Cannot find module" message, or undefined. */
export function missingPackageName(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const named = /Cannot find (?:package|module) '([^']+)'/.exec(message)?.[1];
  if (!named || named.startsWith('.') || path.isAbsolute(named)) return undefined;
  const parts = named.split('/');
  return named.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The error to throw in place of `error` when it is a missing package; `error` itself otherwise. */
export function explainMissingPackage(error: unknown, projectRoot: string, moduleFile: string): unknown {
  const name = missingPackageName(error);
  if (!name) return error;
  const own = name === 'cascade' || name === '@field/cascade-kit';
  const wrapped = new Error(
    `${path.relative(projectRoot, moduleFile) || moduleFile} imports "${name}", which is not installed in ${projectRoot}. `
    + `Run \`npm install\` there${own ? ` ("cascade" and "@field/cascade-kit" are installed per project, as dependencies in its package.json)` : ''}, then run again.`,
  );
  (wrapped as Error & { cause?: unknown }).cause = error;
  return wrapped;
}
