/**
 * Node sources a project imports: cascade.json `"nodes": { "from": ["../commons"] }`.
 *
 * A source is another project folder. Its `nodes/` is searched after the
 * project's own, so a local node of the same name wins, and a graph names an
 * imported node as it names a local one, `project.<name>`: moving a node into
 * commons changes no graph. The node's own relative imports (`../../lib/x`)
 * resolve inside the source, because it compiles from where it lives.
 *
 * A source may import further sources from its own cascade.json. They are
 * followed breadth first, so what a project names directly is searched before
 * what those sources import, and each folder is searched once, at its first
 * place, by canonical path: that is the cycle guard (a source naming the
 * project, or two sources naming each other, adds nothing twice).
 *
 * Imported sources are read-only. Their layers are absolute paths, and the
 * places that write a node module (server/src/project.ts) refuse one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readProjectManifest } from './projectConfig.js';
import { nodeLayersOf, type Derivative } from './derivatives.js';

export interface NodeSource {
  /** Canonical folder of the source project. */
  readonly root: string;
  /** Its `nodes/` folder. */
  readonly nodes: string;
  /** As written in the cascade.json that named it, e.g. `../commons`. */
  readonly declared: string;
  /** The canonical folder whose cascade.json named it. */
  readonly importer: string;
}

/** Deeper than any real chain; a bound so a generated loop of new folders cannot run away. */
const MAX_SOURCES = 64;

function canonical(folder: string): string {
  try { return fs.realpathSync(folder); } catch { return path.resolve(folder); }
}

/** Every source `root` imports, in search order (direct first, then theirs), each once. */
export function nodeSourcesOf(root: string): NodeSource[] {
  const top = canonical(root);
  const seen = new Set([top]);
  const found: NodeSource[] = [];
  const queue = [top];
  while (queue.length) {
    const importer = queue.shift()!;
    let declared: readonly string[];
    try { declared = readProjectManifest(importer).nodeSources; }
    catch (error) {
      if (importer === top) throw error;
      throw new Error(`node source ${importer}: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const entry of declared) {
      const target = path.resolve(importer, entry);
      let real: string;
      try { real = fs.realpathSync(target); } catch {
        throw new Error(`cascade.json nodes.from in ${importer} names ${entry}, which does not exist (${target})`);
      }
      if (!fs.statSync(real).isDirectory()) throw new Error(`cascade.json nodes.from in ${importer} names ${entry}, which is not a folder`);
      if (seen.has(real)) continue;
      seen.add(real);
      if (found.length >= MAX_SOURCES) throw new Error(`cascade.json nodes.from reaches more than ${MAX_SOURCES} node sources from ${top}`);
      found.push({ root: real, nodes: path.join(real, 'nodes'), declared: entry, importer });
      queue.push(real);
    }
  }
  return found;
}

/**
 * Node folders searched in order: the derivative's `nodes/`, the project's
 * (both project-relative), then each imported source's (absolute).
 */
export function projectNodeLayers(root: string, derivative: Derivative | null = null): string[] {
  return [...nodeLayersOf(derivative), ...nodeSourcesOf(root).map((source) => source.nodes)];
}

/** A layer from an imported source rather than the project: only those are absolute. */
export const isImportedLayer = (layer: string): boolean => path.isAbsolute(layer);

function within(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The imported source `file` lies in (canonical comparison), or undefined. */
export function importedSourceOf(root: string, file: string): NodeSource | undefined {
  const target = canonical(file);
  return nodeSourcesOf(root).find((source) => within(source.root, target));
}

/** How a project shows an imported module's home: the source as the project's cascade.json reaches it. */
export function describeSource(root: string, source: NodeSource): string {
  return path.relative(canonical(root), source.root) || source.root;
}
