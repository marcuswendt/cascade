import fs from 'node:fs';
import path from 'node:path';

export interface ProjectManifest {
  readonly name: string;
  readonly commands: Readonly<Record<string, string>>;
  readonly credentials: readonly string[];
  readonly settings: Readonly<Record<string, unknown>>;
  /**
   * Read-only roots outside the project (`"reads": ["../other/data"]`), relative
   * to the project. File reads may resolve into them; writes there are refused.
   */
  readonly reads: readonly string[];
  /**
   * Project folders a node's `files` capability may write stable names into
   * (`"writes": ["renders"]`), beside `.cascade-cache/`. Inside the project only.
   */
  readonly writes: readonly string[];
  /**
   * Read-only node sources (`"nodes": { "from": ["../commons"] }`), relative to
   * the project: folders whose `nodes/` are searched after the project's own
   * (server/src/nodeSources.ts).
   */
  readonly nodeSources: readonly string[];
}

const CREDENTIAL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SECRET_KEY = /^(?:api[_-]?key|apiKey|secret|password|access[_-]?token|refresh[_-]?token|credential|credentials)$/i;

export function readProjectManifest(root: string): ProjectManifest {
  const raw = readRaw(root);
  return normalizeManifest(raw);
}

export function writeProjectManifest(root: string, input: unknown): ProjectManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('project manifest must be an object');
  const value = input as Record<string, unknown>;
  const current = readRaw(root);
  const next = {
    ...current,
    name: typeof value.name === 'string' ? value.name.trim() : '',
    commands: stringRecord(value.commands, 'commands'),
    credentials: credentialNames(value.credentials),
    settings: settingsRecord(value.settings),
  };
  fs.writeFileSync(path.join(root, 'cascade.json'), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return normalizeManifest(next);
}

function readRaw(root: string): Record<string, unknown> {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(root, 'cascade.json'), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('root must be an object');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Cannot read cascade.json: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function normalizeManifest(raw: Record<string, unknown>): ProjectManifest {
  return Object.freeze({
    name: typeof raw.name === 'string' ? raw.name : '',
    commands: Object.freeze(stringRecord(raw.commands, 'commands')),
    credentials: Object.freeze(credentialNames(raw.credentials)),
    settings: Object.freeze(settingsRecord(raw.settings)),
    reads: Object.freeze(relativeFolders(raw.reads, 'reads', true)),
    writes: Object.freeze(relativeFolders(raw.writes, 'writes', false)),
    nodeSources: Object.freeze(nodeSources(raw.nodes)),
  });
}

function nodeSources(input: unknown): string[] {
  if (input === undefined) return [];
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('cascade.json nodes must be an object such as { "from": ["../commons"] }');
  return relativeFolders((input as { from?: unknown }).from, 'nodes.from', true);
}

/**
 * `reads` and `writes`: relative folder paths, normalised with `/` and no
 * trailing slash. `reads` may leave the project with `..` (that is what it is
 * for); `writes` may not, and may not name the project root, `.git` or
 * `nodes`, so a node cannot write over source.
 */
function relativeFolders(input: unknown, label: 'reads' | 'writes' | 'nodes.from', mayLeave: boolean): string[] {
  if (input === undefined) return [];
  const shape = mayLeave ? '"../other/data"' : '"renders"';
  if (!Array.isArray(input)) throw new Error(`cascade.json ${label} must be an array of relative folders such as [${shape}]`);
  const folders = input.map((entry) => {
    if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0') || path.isAbsolute(entry) || /^~/.test(entry))
      throw new Error(`cascade.json ${label}: ${JSON.stringify(entry)} is not a relative folder such as ${shape}`);
    const folder = path.posix.normalize(entry.split('\\').join('/')).replace(/\/+$/, '');
    const leaves = folder === '..' || folder.startsWith('../');
    if (!mayLeave && (leaves || folder === '.' || /^(?:\.git|nodes|\.cascade)(?:\/|$)/.test(folder)))
      throw new Error(`cascade.json writes: ${JSON.stringify(entry)} must be a folder inside the project, not its root, .git, .cascade or nodes`);
    if (mayLeave && folder === '.') throw new Error(`cascade.json ${label}: "." is the project itself, which is always readable`);
    return folder;
  });
  return [...new Set(folders)];
}

function stringRecord(input: unknown, label: string): Record<string, string> {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(`${label} must be an object of strings`);
  const entries = Object.entries(input);
  if (entries.some(([key, value]) => !CREDENTIAL_NAME.test(key) || typeof value !== 'string' || value.includes('\0'))) {
    throw new Error(`${label} must contain safe names and string values`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function credentialNames(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.some((name) => typeof name !== 'string' || !CREDENTIAL_NAME.test(name))) {
    throw new Error('credentials must be an array of safe names');
  }
  return [...new Set(input as string[])];
}

function settingsRecord(input: unknown): Record<string, unknown> {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('settings must be an object');
  assertSafeSettings(input, 0);
  return structuredClone(input as Record<string, unknown>);
}

function assertSafeSettings(value: unknown, depth: number): void {
  if (depth > 12) throw new Error('settings nesting is too deep');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return;
  if (Array.isArray(value)) return value.forEach((item) => assertSafeSettings(item, depth + 1));
  if (!value || typeof value !== 'object') throw new Error('settings must contain JSON values');
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || SECRET_KEY.test(key)) {
      throw new Error(`settings key ${JSON.stringify(key)} looks secret or unsafe; credentials belong outside the project`);
    }
    assertSafeSettings(item, depth + 1);
  }
}
