/**
 * Cascade Commons for `cascade help node` in a project that has not added it:
 * the shared nodes it could use, and exactly how to add them.
 *
 * commonsIndex.json ships in the CLI, so this works on a fresh install with no
 * checkout. It is generated from the public repository by
 * scripts/build-commons-index.mjs; `npm run check:pack` fails when it is stale.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import index from './commonsIndex.json' with { type: 'json' };
import { nodeSourcesOf } from '../../server/src/nodeSources.js';
import { readProjectManifest } from '../../server/src/projectConfig.js';

export const COMMONS_URL = 'https://github.com/marcuswendt/cascade-commons';

/** A shared node as `cascade help node` lists it (a NodeListing, helpCommand.ts). */
export interface CommonsListing {
  readonly module: string;
  readonly summary: string;
  readonly label: string;
  readonly description: string;
  readonly category: string;
  readonly tags: readonly string[];
  /** Runs a Python stage, so the project needs more than the import. */
  readonly python?: boolean;
}

/** How a project adds Commons: `clone` is absent when a copy already sits beside the project. */
export interface CommonsAdd {
  readonly clone?: string;
  readonly file: string;
  /** The `nodes` value for cascade.json, keeping the sources already there. */
  readonly nodes: { readonly from: readonly string[] };
}

const isCommons = (folder: string): boolean => {
  try { return JSON.parse(readFileSync(path.join(folder, 'cascade.json'), 'utf8')).name === 'commons'; } catch { return false; }
};

/** The Commons nodes `project` has not added; none when it imports Commons or is Commons. */
export function commonsListings(project: string): CommonsListing[] {
  try {
    if (isCommons(project) || nodeSourcesOf(project).some((source) => isCommons(source.root))) return [];
  } catch { /* a broken nodes.from is reported by check */ }
  return index.nodes.filter((node) => !existsSync(path.join(project, 'nodes', node.name))).map((node) => ({
    module: `project.${node.name}`,
    summary: `${node.label} — ${node.description}${node.python ? ' (needs Python setup, see below)' : ''}`,
    label: node.label,
    description: node.description,
    category: node.category,
    tags: node.tags,
    ...(node.python ? { python: true } : {}),
  }));
}

export function commonsAdd(project: string): CommonsAdd {
  const root = existsSync(project) ? realpathSync(project) : project;
  const names = ['commons', 'cascade-commons'];
  const beside = (name: string) => path.join(path.dirname(root), name);
  const present = names.find((name) => isCommons(beside(name)));
  const name = present ?? names.find((candidate) => !existsSync(beside(candidate))) ?? 'cascade-commons-nodes';
  let from: readonly string[] = [];
  try { from = readProjectManifest(root).nodeSources; } catch { /* reported by check */ }
  return {
    ...(present ? {} : { clone: `git clone --depth 1 ${COMMONS_URL} "${beside(name)}"` }),
    file: path.join(root, 'cascade.json'),
    nodes: { from: [...from, `../${name}`] },
  };
}

/** The add instruction as an agent reads it; `python` adds what a Python node needs on top. */
export function commonsAddText({ clone, file, nodes }: CommonsAdd, python: boolean): string[] {
  return [
    ...(clone ? ['To add Commons, run:', `  ${clone}`, `then set this key in ${file}:`] : [`To add Commons (already cloned beside this project), set this key in ${file}:`]),
    `  "nodes": ${JSON.stringify(nodes)}`,
    'Then its nodes work like the project\'s own nodes, under the names above.',
    ...(python ? ['Python setup: also copy Commons\' runtime/ folder and the "exec" and "python" keys of its cascade.json into the project, then run cascade doctor --fix.'] : []),
  ];
}
