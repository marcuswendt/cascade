/**
 * Where an API key comes from, shared by `cascade doctor` and the preflight
 * that refuses a graph whose paid node has no key. The order is the one
 * @field/cascade-kit/keys and its Python twin implement: process environment,
 * then the project's `.env` (an override), then the shared store
 * (`$CASCADE_SHARED_ENV`, else ~/Documents/Cascade/commons/.env). Names only,
 * never a value.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type KeySource = 'environment' | 'project .env' | 'shared store';

/** The shared key store's path, whether or not it exists. */
export function sharedEnvFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.CASCADE_SHARED_ENV?.trim() || path.join(os.homedir(), 'Documents', 'Cascade', 'commons', '.env');
}

/** The shared store's text for gen.Model's key lookup; undefined when missing or unreadable. */
export function readSharedEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try { return fs.readFileSync(sharedEnvFile(env), 'utf8'); } catch { return undefined; }
}

/** Names with a non-empty value in a dotenv file; empty when it is missing or unreadable. */
export function envNames(file: string): string[] {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .map((line) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\S/.exec(line)?.[1])
      .filter((name): name is string => Boolean(name));
  } catch { return []; }
}

/** The project's own `.env` names, left out when it is a link to the shared store. */
export function projectEnvNames(root: string, env: NodeJS.ProcessEnv = process.env): Set<string> {
  const projectFile = path.join(root, '.env');
  try {
    if (fs.realpathSync(projectFile) === fs.realpathSync(sharedEnvFile(env))) return new Set();
  } catch { /* one of them is missing: compare nothing */ }
  return new Set(envNames(projectFile));
}

/**
 * Where `name` resolves, or undefined. `names` may be alternatives (`A|B`):
 * the first that resolves wins.
 */
export function keySource(names: string, root: string, env: NodeJS.ProcessEnv = process.env): KeySource | undefined {
  const project = projectEnvNames(root, env);
  const store = new Set(envNames(sharedEnvFile(env)));
  for (const name of names.split('|').map((item) => item.trim()).filter(Boolean)) {
    if (env[name]?.trim()) return 'environment';
    if (project.has(name)) return 'project .env';
    if (store.has(name)) return 'shared store';
  }
  return undefined;
}
