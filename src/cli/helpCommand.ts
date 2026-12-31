/**
 * `cascade help node [<type>] [--project <dir>] [--json]`: a node's
 * declaration from the installed package, with no repository checkout.
 *
 * The built-in definitions are bundled into the CLI, so what this prints is
 * exactly what this build runs: label, description, where it runs, its
 * capabilities, and each input, prop and output with type, default, range and
 * description. A `project.<Name>` (or a bare `<Name>` with a file under
 * `nodes/`) is read statically from the project, as `cascade check` reads it.
 * Without a type it lists every node it knows; a filtered list also names the
 * matching Cascade Commons nodes the project has not added (commonsNodes.ts).
 *
 * Studio's class-based libraries (`cascade.core.*` routing and friends) have no
 * static definition to print; for those it says so and points at the
 * reference shipped beside the CLI (doc/NODE_REFERENCE.md).
 */
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_CATEGORIES, type NodeDefinition } from '../../packages/contracts/src/index.js';
import { headlessBuiltin, headlessBuiltinRegistrations } from './headlessBuiltins.js';
import { COMMONS_URL, commonsAdd, commonsAddText, commonsListings } from './commonsNodes.js';
import { searchNodes } from './nodeSearch.js';
import { describeSource, nodeSourcesOf, type NodeSource } from '../../server/src/nodeSources.js';

export const HELP_NODE_USAGE = 'cascade help node [<type>] [--category <c>] [--search "<words>"] [--all] [--project <dir>] [--json]';

interface NodeHelp {
  readonly module: string;
  readonly source: 'builtin' | 'project';
  readonly definition: NodeDefinition;
  /** For a node imported from a node source (cascade.json `nodes.from`): that source, as the project reaches it. */
  readonly from?: string;
}

/** One line of the node list: what an agent scans to pick a node. */
export interface NodeListing {
  readonly module: string;
  readonly summary: string;
  readonly label?: string;
  readonly description?: string;
  readonly category?: string;
  readonly tags: readonly string[];
  /** Older module ids this node replaces; they resolve with a warning and are not listed themselves. */
  readonly replaces?: readonly string[];
  /** The node source it is imported from (cascade.json `nodes.from`), when it is not the project's own. */
  readonly from?: string;
}

export interface NodeListFilter {
  readonly category?: string;
  readonly search?: string;
  readonly all?: boolean;
}

/** How many rows of a search are printed. */
const SEARCH_ROWS = 10;

/** A node is project-specific by its declared `category`, never by its name: core knows no project families. */
const isProjectNode = (node: NodeListing): boolean => node.category === 'project';

/**
 * The list `cascade help node` prints. `--category` keeps one category;
 * `--search` keeps the nodes close to a plain request, best first
 * (nodeSearch.ts), and for a single word also every node whose text contains
 * it. `project` nodes are left out unless `--all` or `--category project`;
 * `hidden` counts what that left out. `among` is everything the request is
 * judged against, when `nodes` is only part of it.
 */
export function filterNodes<Node extends NodeListing>(nodes: readonly Node[], { category, search, all }: NodeListFilter, among: readonly NodeListing[] = nodes): { nodes: Node[]; hidden: number } {
  if (category && !(NODE_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error(`Unknown category "${category}". Categories: ${NODE_CATEGORIES.join(', ')}.`);
  }
  const inCategory = (node: NodeListing): boolean => !category || (category === 'project' ? isProjectNode(node) : node.category === category);
  const shown = (node: NodeListing): boolean => all || category === 'project' || !isProjectNode(node);
  let kept = nodes.filter(inCategory);
  const request = search?.trim();
  if (request) {
    const close = new Map(searchNodes(among, request, (node) => inCategory(node) && shown(node)).map(({ node }, index) => [node, index]));
    const word = /\s/.test(request) ? undefined : request.toLowerCase();
    const contains = (node: NodeListing): boolean => word !== undefined
      && [node.module, node.label, node.description, ...node.tags, ...(node.replaces ?? [])].join(' ').toLowerCase().includes(word);
    const place = (node: NodeListing): number => close.get(node) ?? close.size;
    kept = kept.filter((node) => close.has(node) || contains(node)).sort((a, b) => place(a) - place(b));
  }
  const visible = kept.filter(shown);
  return { nodes: visible, hidden: kept.length - visible.length };
}

export async function runHelpCommand(args: string[]): Promise<void> {
  const json = args.includes('--json');
  const all = args.includes('--all');
  const valueOf = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at === -1 ? undefined : args[at + 1];
  };
  const projectIndex = args.indexOf('--project');
  const project = path.resolve(projectIndex === -1 ? '.' : args[projectIndex + 1] ?? '.');
  const operands: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (['--project', '--category', '--search'].includes(args[index]!)) index += 1;
    else if (!args[index]!.startsWith('-')) operands.push(args[index]!);
  }
  const [, topic, type] = operands;
  if (topic !== 'node') {
    const { mainHelp } = await import('./helpText.js');
    console.log(mainHelp());
    return;
  }

  if (!type) {
    const filter = { category: valueOf('--category'), search: valueOf('--search'), all };
    const known = await listNodes(project);
    const shared = commonsListings(project);
    const among = [...known, ...shared];
    const { nodes, hidden } = filterNodes(known, filter, among);
    const matching = filter.category || filter.search ? filterNodes(shared, filter, among).nodes : [];
    const add = commonsAdd(project);
    if (json) print({ nodes, hidden, ...(matching.length ? { commons: { status: 'not added to this project', nodes: matching, add, instructions: commonsAddText(add, matching.some((node) => node.python)).join('\n') } } : {}) });
    else {
      const row = (node: NodeListing): string => `  ${node.module.padEnd(28)}${node.category ? `[${node.category}] `.padEnd(13) : ''}${node.summary}`;
      const list = (found: readonly NodeListing[]): string[] => {
        const more = filter.search ? found.length - SEARCH_ROWS : 0;
        return more > 0 ? [...found.slice(0, SEARCH_ROWS).map(row), `  ... and ${more} more, less close: use more exact words, or --json for all.`] : found.map(row);
      };
      const rows = list(nodes);
      const commons = matching.length
        ? [`In Cascade Commons, NOT ADDED to this project yet (${COMMONS_URL}). Add these rather than writing your own:`, ...list(matching), ...commonsAddText(add, matching.some((node) => node.python)), '']
        : shared.length && !filter.category && !filter.search ? [`Cascade Commons has ${shared.length} more shared nodes, not added to this project: --search "<words>" finds them.`] : [];
      const none = matching.length ? '  No built-in or project node matches.' : `  No node matches.${filter.search ? ' Nothing is close to those words.' : ''}`;
      const note = hidden ? [`${hidden} project node${hidden === 1 ? '' : 's'} hidden: --all or --category project shows them.`] : [];
      const libraries = 'Libraries: core, geo, math, pop, scene, image, assert (always on); audio, anim, video, gen (declare in cascade.json "libraries").';
      console.log([...(rows.length ? rows : [none]), '', ...commons, ...note, libraries, 'New node? Start in <project>/nodes; commons only once a second project reuses it; core only for essential types and operations (doc/PROJECT_AUTHORING.md, "Where a node goes").', HELP_NODE_USAGE].join('\n'));
    }
    return;
  }

  const found = await findNode(type, project);
  if (found) {
    if (json) print(found);
    else console.log(formatNode(found));
    return;
  }
  const studio = studioNode(type);
  if (studio) {
    const message = `${type} is a class-based Studio node (${studio}): it has no static definition to print. Its ports are in Studio's Definition panel; doc/NODE_REFERENCE.md in this package lists it.`;
    if (json) print({ module: type, source: 'studio', message });
    else console.log(message);
    return;
  }
  const shared = commonsListings(project).find((node) => [node.module, node.module.replace('project.', '')].includes(type));
  if (shared) throw new Error([`${shared.module} is in Cascade Commons (${COMMONS_URL}), NOT ADDED to this project yet: ${shared.summary}`, ...commonsAddText(commonsAdd(project), Boolean(shared.python))].join('\n'));
  const near = (await listNodes(project)).map((node) => node.module)
    .filter((id) => id.toLowerCase().includes(type.toLowerCase().replace(/^.*\./, ''))).slice(0, 6);
  throw new Error(`No node type "${type}".${near.length ? ` Did you mean ${near.join(', ')}?` : ''} cascade help node lists them all.`);
}

function print(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data)}\n`);
}

/** A module id, a short name (`Circle`, `NotBlank`), or a project node name. */
export async function findNode(type: string, project: string): Promise<NodeHelp | undefined> {
  const exact = headlessBuiltin(type);
  if (exact) return { module: exact.moduleId, source: 'builtin', definition: exact.definition };
  const name = type.slice(type.lastIndexOf('.') + 1);
  if (!type.includes('.') || type.startsWith('project.')) {
    const local = await projectDefinition(project, name);
    const from = projectNodeFile(project, name)?.from;
    if (local) return { module: `project.${name}`, source: 'project', definition: local, ...(from ? { from } : {}) };
  }
  if (type.includes('.')) return undefined;
  const short = headlessBuiltinRegistrations.filter((registration) => registration.moduleId.slice(registration.moduleId.lastIndexOf('.') + 1).toLowerCase() === name.toLowerCase());
  return short.length === 1 ? { module: short[0]!.moduleId, source: 'builtin', definition: short[0]!.definition } : undefined;
}

/** Where `project.<name>` lives: the project's nodes/, else the first imported source with it (cascade.json `nodes.from`). */
function projectNodeFile(project: string, name: string): { file: string; from?: string } | undefined {
  if (existsSync(path.join(project, 'nodes', name, 'index.ts'))) return { file: path.join(project, 'nodes', name, 'index.ts') };
  let sources: NodeSource[] = [];
  try { sources = nodeSourcesOf(project); } catch { return undefined; }
  const source = sources.find((item) => existsSync(path.join(item.nodes, name, 'index.ts')));
  return source ? { file: path.join(source.nodes, name, 'index.ts'), from: describeSource(project, source) } : undefined;
}

async function projectDefinition(project: string, name: string): Promise<NodeDefinition | undefined> {
  if (!projectNodeFile(project, name)) return undefined;
  const { moduleDefinitions } = await import('./projectRuntime.js');
  const definitions = await moduleDefinitions(path.join(project, 'index.cascade'), [`project.${name}`]);
  return definitions.get(`project.${name}`);
}

/** Every built-in node, then the project's own and imported ones. */
export async function listNodes(project: string): Promise<NodeListing[]> {
  const listing = (module: string, definition: NodeDefinition): NodeListing => ({
    module,
    summary: [definition.label, definition.description].filter(Boolean).join(' — '),
    label: definition.label,
    description: definition.description,
    category: definition.category,
    tags: definition.tags ?? [],
    ...(definition.replaces?.length ? { replaces: definition.replaces.map((entry) => entry.module) } : {}),
  });
  const builtins = headlessBuiltinRegistrations.map((registration) => listing(registration.moduleId, registration.definition));
  // The project's nodes/, then each imported source's; a project node shadows an imported one.
  const folders = [path.join(project, 'nodes')];
  try { folders.push(...nodeSourcesOf(project).map((source) => source.nodes)); } catch { /* reported by check */ }
  const names = new Set<string>();
  for (const folder of folders) {
    try {
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) if (entry.isDirectory()) names.add(entry.name);
    } catch { /* not a project, or a source without nodes/ */ }
  }
  const local: NodeListing[] = [];
  for (const name of [...names].sort()) {
    const definition = await projectDefinition(project, name).catch(() => undefined);
    const from = projectNodeFile(project, name)?.from;
    const node = definition ? listing(`project.${name}`, definition) : { module: `project.${name}`, summary: '(dynamic or unreadable definition)', tags: [] };
    local.push(from ? { ...node, from, summary: [node.summary, `(from ${from})`].filter(Boolean).join(' ') } : node);
  }
  // An aliased old id is hidden: its keeper lists it under "replaces".
  const manifest = await fs.readFile(path.join(project, 'cascade.json'), 'utf8').then((text) => JSON.parse(text).aliases, () => undefined);
  const aliased = new Set<string>([
    ...builtins.flatMap((node) => node.replaces ?? []),
    ...local.flatMap((node) => node.replaces ?? []),
    ...(manifest && typeof manifest === 'object' ? Object.keys(manifest) : []),
  ]);
  return [...builtins.sort((a, b) => a.module.localeCompare(b.module)), ...local].filter((node) => !aliased.has(node.module));
}

export function formatNode({ module, source, definition, from }: NodeHelp): string {
  const origin = from ? ` (imported from ${from}, read-only)` : source === 'project' ? ' (project node)' : '';
  const lines = [`${module}${definition.label ? ` — ${definition.label}` : ''}${origin}`];
  if (definition.description) lines.push(definition.description);
  if (definition.why) lines.push(`Why it exists: ${definition.why.replace(/\s+/g, ' ').trim()}`);
  if (definition.category || definition.tags?.length) lines.push([definition.category && `Category: ${definition.category}.`, definition.tags?.length && `Tags: ${definition.tags.join(', ')}.`].filter(Boolean).join(' '));
  if (definition.replaces?.length) lines.push(`Replaces: ${definition.replaces.map((entry) => entry.module).join(', ')} (old graphs naming these still load, with a warning).`);
  lines.push('', `Runs on ${definition.runsOn}.${definition.capabilities?.length ? ` Capabilities: ${definition.capabilities.join(', ')}.` : ''}`);
  for (const [heading, group] of [['Inputs', definition.inputs], ['Props', definition.props], ['Outputs', definition.outputs]] as const) {
    const entries = Object.entries(group ?? {});
    if (!entries.length) continue;
    lines.push('', `${heading}:`);
    for (const [name, port] of entries) lines.push(`  ${describePort(name, port as Record<string, unknown>)}`);
  }
  const firstInput = Object.keys(definition.inputs ?? {})[0];
  const firstOutput = Object.keys(definition.outputs ?? {})[0];
  const firstProp = Object.keys(definition.props ?? {})[0];
  lines.push('', 'Use:', `  cascade node add <graph> ${module}`);
  if (firstOutput) lines.push(`  cascade connect <graph> <node>.${firstOutput} <other>.<input>`);
  if (firstInput) lines.push(`  cascade connect <graph> <other>.<output> <node>.${firstInput}`);
  if (firstProp) lines.push(`  cascade set <graph> <node>.${firstProp} <value>`);
  return lines.join('\n');
}

function describePort(name: string, port: Record<string, unknown>): string {
  if (port.kind === 'trigger') return `${name}  trigger`;
  const parts = [`${name}  ${String(port.type)}`];
  if ('default' in port) parts.push(`default ${JSON.stringify(port.default)}`);
  if (port.min !== undefined || port.max !== undefined) parts.push(`range ${port.min ?? ''}…${port.max ?? ''}`);
  if (Array.isArray(port.options)) parts.push(`options ${(port.options as { value: unknown }[]).map((option) => JSON.stringify(option?.value ?? option)).join(' | ')}`);
  if (port.expression) parts.push(`expression ${String(port.expression)}`);
  const line = parts.join(', ');
  return port.description ? `${line}  — ${String(port.description)}` : line;
}

/** The Studio library a class-based node is listed under in the shipped reference, if any. */
function studioNode(type: string): string | undefined {
  const reference = referenceFile();
  if (!reference) return undefined;
  const text = readFileSync(reference, 'utf8');
  const studio = text.slice(text.indexOf('## Studio node libraries'));
  const name = type.slice(type.lastIndexOf('.') + 1);
  const library = /^### (.+?) — `(cascade\.[a-z]+)\.\*`/gm;
  let match: RegExpExecArray | null;
  const sections: { label: string; namespace: string; at: number }[] = [];
  while ((match = library.exec(studio))) sections.push({ label: match[1]!, namespace: match[2]!, at: match.index });
  for (const [index, section] of sections.entries()) {
    const body = studio.slice(section.at, sections[index + 1]?.at ?? studio.length);
    if (type.includes('.') && !type.startsWith(`${section.namespace}.`)) continue;
    if (body.includes(`\`${name}\``)) return `${section.namespace}.${name}, ${section.label} library`;
  }
  return undefined;
}

/** doc/NODE_REFERENCE.md beside the CLI: `dist/cli/index.js` and `src/cli/helpCommand.ts` are both two levels down. */
function referenceFile(): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.resolve(here, '..', '..', 'doc', 'NODE_REFERENCE.md'), path.resolve(here, '..', 'doc', 'NODE_REFERENCE.md')]) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}
