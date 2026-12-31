/**
 * What an agent reads when it makes a new node: up to three existing nodes
 * that come closest, and a request for one line on why they don't do (the
 * definition's `why`). It informs; nothing here stops or fails a command.
 */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { commonsListings } from './commonsNodes.js';
import { findNode, listNodes } from './helpCommand.js';
import { nameWords, searchNodes } from './nodeSearch.js';

export interface NewNode {
  readonly name: string;
  /** What it does in words, tried when its name says nothing the library knows. */
  readonly about?: string;
}

/** Up to three rows under a heading; none when nothing is close. */
export async function closestLines(project: string, { name, about }: NewNode): Promise<string[]> {
  try {
    const shared = new Set<object>(commonsListings(project));
    const nodes = [...await listNodes(project), ...(shared as Set<ReturnType<typeof commonsListings>[number]>)].filter((node) => node.module !== `project.${name}`);
    // A file called piece.ts or a trailing version number names nothing.
    const words = nameWords(name).replace(/\b(?:piece|node|v?\d+)\b/gi, ' ');
    let close = searchNodes(nodes, words);
    if (!close.length && about) close = searchNodes(nodes, about);
    if (!close.length) return [];
    return [`Closest existing nodes to ${name}:`, ...close.slice(0, 3).map(({ node }) => {
      const text = node.description ?? node.summary;
      return `  ${node.module}  ${text.length > 90 ? `${text.slice(0, 87).trimEnd()}...` : text}${shared.has(node) ? ' (Cascade Commons, not added)' : ''}`;
    })];
  } catch { return []; }
}

/**
 * The notice for nodes just added to a graph, for nodes written by hand: only
 * for the project's own node, with no `why`, that no graph used before.
 * `added` holds the module ids once per node added; `graphs` lists the
 * project's graph files.
 */
export async function newNodeNotices(project: string, graph: { file: string; modules: readonly string[] }, added: readonly string[], graphs: () => Promise<string[]>): Promise<string[]> {
  const notices: string[] = [];
  for (const module of new Set(added)) {
    const name = /^project\.([^.@]+)$/.exec(module)?.[1];
    if (!name || !existsSync(path.join(project, 'nodes', name, 'index.ts'))) continue;
    const definition = (await findNode(module, project))?.definition;
    if (!definition || definition.why) continue;
    const count = (modules: readonly string[]): number => modules.filter((id) => id === module || id.startsWith(`${module}@`)).length;
    if (count(graph.modules) > count(added)) continue;
    const others = (await graphs()).filter((file) => path.resolve(file) !== path.resolve(graph.file));
    const texts = await Promise.all(others.map((file) => fs.readFile(file, 'utf8').catch(() => '')));
    if (texts.some((text) => text.includes(`"${module}"`) || text.includes(`"${module}@`))) continue;
    notices.push([
      ...await closestLines(project, { name, about: definition.description }),
      `${module} is new: add why: '...' to its definition, one line on why existing nodes don't do.`,
    ].join('\n'));
  }
  return notices;
}
