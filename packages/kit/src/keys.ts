// API keys for Cascade projects: one rule, shared by default (Marcus, 25 Nov 2026).
// A key name resolves as: process env, then <project>/.env (an override, only if
// the project sets one), then the shared store ~/Documents/Cascade/commons/.env.
// Node only (`@field/cascade-kit/keys`). Values are returned to the caller that
// needs them and never logged; `keyReport` carries names and sources only.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type KeySource = 'env' | 'project' | 'shared';

export interface ResolvedKey {
  readonly name: string;
  readonly value: string;
  readonly source: KeySource;
}

export interface KeyOptions {
  /** The project directory whose `.env` may override the shared store. */
  readonly project?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The shared store file. Default: `$CASCADE_SHARED_ENV`, else `~/Documents/Cascade/commons/.env`. */
  readonly shared?: string;
}

export function sharedEnvPath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.CASCADE_SHARED_ENV?.trim() || join(homedir(), 'Documents', 'Cascade', 'commons', '.env');
}

/** `NAME=value` lines of a dotenv file; quotes stripped, `export ` and comments tolerated. Empty values are dropped. */
export function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    const value = line.slice(at + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
    if (value) out[line.slice(0, at).trim()] = value;
  }
  return out;
}

/** The first of `names` that resolves, in order of names, then of sources. Undefined when none does. */
export function resolveKey(names: string | readonly string[], options: KeyOptions = {}): ResolvedKey | undefined {
  const list = typeof names === 'string' ? [names] : names;
  const env = options.env ?? process.env;
  const sharedFile = options.shared ?? sharedEnvPath(env);
  const projectFile = options.project ? join(options.project, '.env') : undefined;
  // The shared store's own project (commons) has no override: its .env is the store.
  const same = projectFile !== undefined && existsSync(projectFile) && existsSync(sharedFile) && realpathSync(projectFile) === realpathSync(sharedFile);
  const project = projectFile && !same ? parseEnvFile(projectFile) : {};
  const shared = parseEnvFile(sharedFile);
  for (const name of list) {
    const fromEnv = env[name]?.trim();
    if (fromEnv) return { name, value: fromEnv, source: 'env' };
    if (project[name]) return { name, value: project[name]!, source: 'project' };
    if (shared[name]) return { name, value: shared[name]!, source: 'shared' };
  }
  return undefined;
}

/** Like `resolveKey`, or throws a sentence that names the three places and never a value. */
export function requireKey(names: string | readonly string[], options: KeyOptions = {}): ResolvedKey {
  const found = resolveKey(names, options);
  if (found) return found;
  const list = typeof names === 'string' ? [names] : names;
  throw new Error(`no ${list.join(' or ')}: set it in the environment, in the project's .env, or in the shared store (${sharedEnvPath(options.env)})`);
}

/** Names and where each resolves from. `undefined` source means it does not resolve. Never values. */
export function keyReport(names: readonly string[], options: KeyOptions = {}): { name: string; source: KeySource | undefined }[] {
  return names.map((name) => ({ name, source: resolveKey(name, options)?.source }));
}
