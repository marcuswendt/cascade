/**
 * Brand derivatives: a folder inside a project holding `derivative.json`, its
 * own graph and its own `nodes/`, with a parent link to the project graph it
 * was forked from (FIELD-Pulse plan, 17 Dec 2026, stage 2).
 *
 * Two rules live here so the CLI and the server read them the same way:
 *
 * - A graph's project root is the nearest folder at or above the graph that
 *   holds `cascade.json`; with none, the graph's own folder (unchanged).
 * - A graph inside a derivative folder loads `project.<name>` from the
 *   derivative's `nodes/` first, then from the project's `nodes/`. The first
 *   layer that has the module (or, for a pin, that version of it) wins.
 */
import fs from 'node:fs';
import path from 'node:path';

export const DERIVATIVE_FILE = 'derivative.json';

export interface Derivative {
  readonly id: string;
  readonly name: string;
  /** The Studio mode name it opens as ("IBM Quantum"); its name when not given. */
  readonly studioMode: string;
  /** The parent it was forked from, `gradient-volumes@1`. */
  readonly parent: string;
  /** The parent's graph, project-relative, when declared. */
  readonly parentGraph?: string;
  /** Its own graph, project-relative (posix). */
  readonly graph: string;
  /** Its folder, project-relative (posix). */
  readonly folder: string;
  /** Lib pins, `{ "pulse-stages": 1 }`: unpinned imports of lib/<name> from its nodes resolve to that version. */
  readonly libs: Readonly<Record<string, number>>;
}

/** What an export records of the derivative it was made in: who it is and what it came from, no paths. */
export interface DerivativeStamp {
  readonly id: string;
  readonly name: string;
  readonly studioMode: string;
  readonly parent: string;
  readonly parentGraph?: string;
}

export function derivativeStamp(derivative: Derivative): DerivativeStamp {
  const { id, name, studioMode, parent, parentGraph } = derivative;
  return { id, name, studioMode, parent, ...(parentGraph ? { parentGraph } : {}) };
}

/** The nearest folder at or above `graphFile` holding cascade.json, else the graph's folder. */
export function projectRootOf(graphFile: string): string {
  const start = path.dirname(path.resolve(graphFile));
  for (let directory = start; ; directory = path.dirname(directory)) {
    if (fs.existsSync(path.join(directory, 'cascade.json'))) return directory;
    if (path.dirname(directory) === directory) return start;
  }
}

const posix = (value: string) => value.split(path.sep).join('/');

/** Read and check `<root>/<folder>/derivative.json`. Throws with the file named. */
export function readDerivative(root: string, folder: string): Derivative {
  const file = path.join(root, folder, DERIVATIVE_FILE);
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = (key: string) => (typeof raw[key] === 'string' && raw[key] ? raw[key] as string : undefined);
  const id = text('id') ?? path.basename(folder);
  const parent = text('parent');
  if (!parent) throw new Error(`${file}: "parent" is required, like "gradient-volumes@1"`);
  const graphName = text('graph') ?? `${id}.cascade`;
  if (!graphName.endsWith('.cascade') || graphName.includes('..') || path.isAbsolute(graphName))
    throw new Error(`${file}: "graph" must be a .cascade file inside the derivative folder`);
  const libs: Record<string, number> = {};
  const declared = raw.libs;
  if (declared !== undefined) {
    if (!declared || typeof declared !== 'object' || Array.isArray(declared)) throw new Error(`${file}: "libs" must be an object like { "pulse-stages": 1 }`);
    for (const [name, version] of Object.entries(declared as Record<string, unknown>)) {
      if (!Number.isInteger(version) || (version as number) < 1) throw new Error(`${file}: libs.${name} must be a whole number of at least 1`);
      libs[name.replace(/^lib\//, '')] = version as number;
    }
  }
  const name = text('name') ?? id;
  return {
    id, name, studioMode: text('studioMode') ?? name, parent,
    ...(text('parentGraph') ? { parentGraph: text('parentGraph') } : {}),
    graph: posix(path.join(folder, graphName)), folder: posix(folder), libs,
  };
}

/** Every derivative of a project: `derivatives/<id>/derivative.json`, sorted by id. */
export function listDerivatives(root: string): Derivative[] {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(path.join(root, 'derivatives'), { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, 'derivatives', entry.name, DERIVATIVE_FILE)))
    .map((entry) => readDerivative(root, path.join('derivatives', entry.name)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The nearest derivative folder between `graphFile` and `root` (the root itself never counts), or null. */
export function derivativeOfGraph(root: string, graphFile: string): Derivative | null {
  const top = path.resolve(root);
  for (let directory = path.dirname(path.resolve(top, graphFile)); directory !== top && directory.startsWith(`${top}${path.sep}`); directory = path.dirname(directory)) {
    if (fs.existsSync(path.join(directory, DERIVATIVE_FILE))) return readDerivative(top, path.relative(top, directory));
  }
  return null;
}

/** Project-relative node folders, searched in order: the derivative's own first. */
export function nodeLayersOf(derivative: Derivative | null): string[] {
  return derivative ? [path.join(derivative.folder, 'nodes'), 'nodes'] : ['nodes'];
}
