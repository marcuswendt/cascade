/**
 * The CLI side of node aliases (see packages/runtime/src/aliases.ts): where the
 * table comes from (built-in `replaces`, project node definitions, cascade.json
 * `aliases`) and the one function every load path calls before it prepares a
 * graph. The graph file is not rewritten here; `rewriteAliasedGraph` is what
 * `cascade check --fix` uses.
 */
import fs from 'node:fs/promises';
import { projectRootOf } from '../../server/src/derivatives.js';
import { projectNodeLayers } from '../../server/src/nodeSources.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadTypescript } from './typescriptLazy.js';
import type { NodeDefinition } from '../../packages/contracts/src/index.js';
import { builtinNodeRegistration, builtinNodeRegistrations } from '../../packages/runtime/src/builtins/index.js';
import { extractNodeDefinition } from '../../packages/runtime/src/definition/extract.js';
import {
  CONVENTION_PROP_ALIASES,
  aliasTable,
  applyAliases,
  applyPropConventions,
  type AliasTable,
} from '../../packages/runtime/src/aliases.js';
import { headlessBuiltin, headlessBuiltinRegistrations } from './headlessBuiltins.js';

export interface ResolvedGraph {
  /** The document to load: aliased modules and old prop spellings resolved. */
  document: any;
  /** `node/deprecated-alias` and `node/deprecated-prop-alias` lines, one per old id. */
  warnings: string[];
  /** Whether the resolved document differs from the one read from disk. */
  changed: boolean;
}

type Lookup = (file: string, ids: readonly string[]) => Promise<Map<string, NodeDefinition | undefined>>;

const idOf = (node: any): string =>
  typeof node?.module === 'string' ? node.module : typeof node?.type === 'string' ? node.type : '';

function builtinDefinition(id: string): NodeDefinition | undefined {
  return (builtinNodeRegistration(id) ?? headlessBuiltin(id))?.definition;
}

/** The module file of a `project.` id in the first node layer that has it (imports included), or null. */
function projectModulePath(root: string, id: string): string | null {
  if (!id.startsWith('project.')) return null;
  const name = id.slice('project.'.length);
  return projectNodeLayers(root).map((layer) => path.resolve(root, layer, name, 'index.ts')).find((file) => existsSync(file)) ?? null;
}

async function readManifestAliases(root: string): Promise<unknown> {
  try { return JSON.parse(await fs.readFile(path.join(root, 'cascade.json'), 'utf8')).aliases; }
  catch { return undefined; }
}

/** `replaces` declared by project node definitions: only files that mention it are parsed. */
async function projectReplaces(root: string): Promise<Array<{ moduleId: string; definition: NodeDefinition }>> {
  const found: Array<{ moduleId: string; definition: NodeDefinition }> = [];
  const files = new Map<string, string>();
  for (const layer of projectNodeLayers(root)) {
    let names: string[] = [];
    try { names = await fs.readdir(path.resolve(root, layer)); } catch { continue; }
    // A project node shadows an imported one of the same name.
    for (const name of names) if (!files.has(name)) files.set(name, path.resolve(root, layer, name, 'index.ts'));
  }
  for (const [name, file] of files) {
    let source: string;
    try { source = await fs.readFile(file, 'utf8'); } catch { continue; }
    if (!/\breplaces\s*:/.test(source)) continue;
    const extracted = extractNodeDefinition(source, file, await loadTypescript());
    if (extracted.ok) found.push({ moduleId: `project.${name}`, definition: extracted.definition });
  }
  return found;
}

async function buildTable(root: string, document: any): Promise<AliasTable> {
  const builtins = [...builtinNodeRegistrations, ...headlessBuiltinRegistrations];
  const manifest = await readManifestAliases(root);
  const wanted = (document.nodes as any[]).map(idOf).filter((id) => id && !builtinDefinition(id));
  const needsProject = wanted.some((id) => {
    const file = projectModulePath(root, id);
    return !file || !existsSync(file);
  });
  return aliasTable([...builtins, ...(needsProject ? await projectReplaces(root) : [])], manifest);
}

export async function resolveGraphAliases(file: string, document: any, lookup: Lookup): Promise<ResolvedGraph> {
  if (!document || !Array.isArray(document.nodes)) return { document, warnings: [], changed: false };
  const root = projectRootOf(path.resolve(file));
  const table = await buildTable(root, document);
  const exists = (id: string) => {
    if (builtinDefinition(id)) return true;
    const candidate = projectModulePath(root, id);
    return candidate !== null && existsSync(candidate);
  };
  const modules = applyAliases(document, table, exists);

  const old = new Set(Object.values(CONVENTION_PROP_ALIASES).flat());
  const spelled = [...new Set((modules.document.nodes as any[])
    .filter((node) => node?.props && Object.keys(node.props).some((name) => old.has(name)))
    .map(idOf)
    .filter(Boolean))];
  const fetched = spelled.some((id) => !builtinDefinition(id)) ? await lookup(file, spelled.filter((id) => !builtinDefinition(id))) : new Map();
  const props = applyPropConventions(modules.document, (id) => builtinDefinition(id) ?? fetched.get(id));

  const warnings = [...modules.warnings, ...props.warnings];
  return { document: props.document, warnings, changed: props.document !== document };
}

/** Rewrite a graph file to its resolved form (`cascade check --fix`); true when it changed. */
export async function rewriteAliasedGraph(file: string, lookup: Lookup): Promise<boolean> {
  const original = await fs.readFile(file, 'utf8');
  const resolved = await resolveGraphAliases(file, JSON.parse(original), lookup);
  if (!resolved.changed) return false;
  const indent = /^\{\n( +)"/.exec(original)?.[1].length ?? 2;
  const { revisionOf, saveGraphFile } = await import('../../server/src/graphSave.js'); // on use: a run only reads graphs
  await saveGraphFile(file, `${JSON.stringify(resolved.document, null, indent)}${original.endsWith('\n') ? '\n' : ''}`, { base: revisionOf(original) });
  return true;
}
