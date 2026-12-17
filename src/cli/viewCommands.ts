/**
 * `cascade params` and `cascade open`: what a viewer needs from a graph.
 *
 * `params` reads a graph file and returns its parameters as data, never
 * cooking it: the editor-published parameters with their current values, then
 * every node in chain order (source to output) with its stored props. Cairn
 * draws this beside a render. `open` starts the project's managed Studio
 * (`cascade serve`) if it is not running and returns the URL that opens that
 * one graph (`/?graph=<file>`, read by Studio at startup).
 *
 * Both print one JSON document with `--json` (the verbs' row says `keep`).
 */

import fs from 'node:fs';
import { derivativeOfGraph, projectRootOf } from '../../server/src/derivatives.js';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { buildDeepLinkUrl } from '../utils/deepLink.js';

const MAX_NODES = 200;
const MAX_TEXT = 120;

export interface ParamNode {
  readonly id: string;
  readonly type: string;
  readonly label?: string;
  readonly props: Readonly<Record<string, unknown>>;
}

export interface ParamsResult {
  readonly graph: string;
  readonly file: string;
  readonly name: string | null;
  readonly nodeCount: number;
  readonly truncated: boolean;
  readonly published: readonly { id: string; label: string; group?: string; node: string; prop: string; value: unknown }[];
  readonly chain: readonly ParamNode[];
}

/** A prop value short enough to show: long strings and big objects are cut. */
function shown(value: unknown): unknown {
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  if (value !== null && typeof value === 'object') {
    const text = JSON.stringify(value);
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : value;
  }
  return value;
}

/** Node ids in dependency order: a node follows everything wired into it. File order breaks ties. */
function chainOrder(ids: readonly string[], wires: readonly string[]): string[] {
  const index = new Map(ids.map((id, position) => [id, position]));
  const after = new Map<string, string[]>();
  const waiting = new Map(ids.map((id) => [id, 0]));
  for (const wire of wires) {
    const match = /^(.+?)\.[^.\s]+ -> (.+?)\.[^.\s]+$/.exec(wire);
    if (!match || !index.has(match[1]) || !index.has(match[2]) || match[1] === match[2]) continue;
    after.set(match[1], [...(after.get(match[1]) ?? []), match[2]]);
    waiting.set(match[2], (waiting.get(match[2]) ?? 0) + 1);
  }
  const ready = ids.filter((id) => waiting.get(id) === 0);
  const order: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => index.get(a)! - index.get(b)!);
    const id = ready.shift()!;
    order.push(id);
    for (const next of after.get(id) ?? []) {
      waiting.set(next, waiting.get(next)! - 1);
      if (waiting.get(next) === 0) ready.push(next);
    }
  }
  // A cycle cannot be ordered; keep its nodes, in file order, rather than drop them.
  return [...order, ...ids.filter((id) => !order.includes(id))];
}

export async function paramsOf(file: string): Promise<ParamsResult> {
  const { GraphFile } = await import('./graphFile.js');
  const { readGraph } = await import('../../packages/runtime/src/edit/index.js');
  const opened = await GraphFile.open(file);
  const read = readGraph(opened.document);
  const top = read.nodes.filter((node) => node.parent === null && !/\.(Input|Output)$/.test(node.module));
  const byId = new Map(top.map((node) => [node.id, node]));
  const order = chainOrder(top.map((node) => node.id), read.wires);
  const kept = order.slice(0, MAX_NODES);

  const editor = (opened.document as { editor?: { parameters?: readonly { id: string; node: string; prop: string; label?: string; group?: string }[] } }).editor;
  const published = (editor?.parameters ?? []).map((parameter) => ({
    id: parameter.id,
    label: parameter.label ?? parameter.id,
    ...(parameter.group ? { group: parameter.group } : {}),
    node: parameter.node,
    prop: parameter.prop,
    value: shown(opened.document.nodes.find((node) => node.id === parameter.node)?.props?.[parameter.prop]),
  }));

  return {
    graph: path.resolve(file),
    file: path.basename(file),
    name: read.name,
    nodeCount: top.length,
    truncated: order.length > kept.length,
    published,
    chain: kept.map((id) => {
      const node = byId.get(id)!;
      return {
        id,
        type: node.module.replace(/^cascade\./, ''),
        ...(node.comment ? { label: node.comment } : {}),
        props: Object.fromEntries(Object.entries(node.props ?? {}).map(([key, value]) => [key, shown(value)])),
      };
    }),
  };
}

export interface OpenResult {
  readonly graph: string;
  readonly project: string;
  readonly url: string;
  readonly started: boolean;
  readonly opened: boolean;
}

export interface OpenOptions {
  readonly browser: boolean;
  /** A node id, or a subnet path, to select and centre on. */
  readonly node?: string;
  /** A frame to seek the timeline to. */
  readonly frame?: number;
  /**
   * A lock id from the graph's project. It must have been made from this graph;
   * it supplies the node (unless `node` is given) and rides in the URL as `lock=`.
   */
  readonly lock?: string;
}

/** The node and id a lock names, checked against the graph it is opened on. */
export async function resolveOpenLock(graph: string, lockId: string): Promise<{ id: string; node: string }> {
  const { readLock } = await import('./locks/lock.js');
  const project = projectRootOf(graph);
  const { lock } = await readLock(project, lockId);
  if (path.resolve(project, lock.graph.file) !== graph) {
    throw new Error(`Lock ${lock.id} was made from ${lock.graph.file}, not ${path.basename(graph)}; open that graph instead`);
  }
  return { id: lock.id, node: lock.graph.node };
}

export async function openGraph(file: string, options: OpenOptions): Promise<OpenResult> {
  const graph = path.resolve(file);
  if (!graph.endsWith('.cascade')) throw new Error(`A graph file ends in .cascade: ${file}`);
  if (!fs.existsSync(graph)) throw new Error(`No graph at ${graph}`);
  const project = projectRootOf(graph);
  const lock = options.lock ? await resolveOpenLock(graph, options.lock) : undefined;

  const { servicePaths } = await import('../../server/src/serve/files.js');
  const { statusOf } = await import('../../server/src/serve/command.js');
  const paths = servicePaths(project);
  let status = statusOf(paths);
  let started = false;
  if (!status.running) {
    // The same start `cascade serve start` does, in a child: it detaches the supervisor and waits for Studio to listen.
    const script = process.argv[1];
    const run = spawnSync(process.execPath, [...process.execArgv, ...(script ? [fs.realpathSync(script)] : []), 'serve', 'start', project, '--json'], { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`Studio did not start for ${project}: ${(run.stderr || run.stdout).trim().split('\n').slice(-3).join(' ')}`);
    status = statusOf(paths);
    started = true;
  }
  if (!status.url) throw new Error(`Studio for ${project} is not listening yet; see ${status.logFile}`);

  const url = openUrl(status.url, project, graph, { node: options.node ?? lock?.node, frame: options.frame, lock: lock?.id });
  if (options.browser) spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  return { graph, project, url, started, opened: options.browser };
}

/** The Studio URL for `graph` in `project`; a graph inside a brand derivative carries `derivative=<id>`. */
export function openUrl(base: string, project: string, graph: string, link: { node?: string; frame?: number; lock?: string } = {}): string {
  const derivative = derivativeOfGraph(project, graph)?.id;
  return buildDeepLinkUrl(base, { graph: path.relative(project, graph).split(path.sep).join('/'), ...(derivative ? { derivative } : {}), ...link });
}

export const VIEW_USAGE = `Usage:
  cascade params <graph-file> [--json]
  cascade open <graph-file> [--node <id>] [--frame <n>] [--lock <id>] [--no-open] [--json]

params  Published parameters and each node's stored props, in chain order. Does not cook.
open    Start Studio for the graph's folder if it is not running and open it on that graph.
        A graph inside a brand derivative opens in its derivative mode (derivative=<id> in the URL).
        --node selects that node (a subnet path like /sub/blur works), centres the canvas on it and shows it in the viewer.
        --frame seeks the timeline to that frame. Studio ignores an unknown node or an out-of-range frame.
        --lock <id> opens on the node a lock was made from (the lock must come from this graph); --node overrides the node.
        --no-open prints the URL only.`;

/** Run `params` or `open` from its command line (args[0] is the verb). */
export async function runViewCommand(args: readonly string[]): Promise<void> {
  const [verb, ...rest] = args;
  const json = rest.includes('--json');
  const valueFlags = new Set(['--node', '--frame', '--lock']);
  const flagValue = (name: string): string | undefined => {
    const at = rest.indexOf(name);
    if (at < 0) return undefined;
    const value = rest[at + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value\n${VIEW_USAGE}`);
    return value;
  };
  const file = rest.find((arg, index) => !arg.startsWith('--') && !valueFlags.has(rest[index - 1] ?? ''));
  if (!file) throw new Error(VIEW_USAGE);

  if (verb === 'params') {
    const result = await paramsOf(file);
    if (json) { process.stdout.write(`${JSON.stringify(result)}\n`); return; }
    console.log(`${result.name ?? result.file}  (${result.nodeCount} nodes)`);
    for (const p of result.published) console.log(`  ${p.label} = ${JSON.stringify(p.value)}  [${p.node}.${p.prop}]`);
    for (const node of result.chain) console.log(`  ${node.id}  ${node.type}  ${JSON.stringify(node.props)}`);
    return;
  }
  const rawFrame = flagValue('--frame');
  const frame = rawFrame === undefined ? undefined : Number(rawFrame);
  if (frame !== undefined && !Number.isFinite(frame)) throw new Error(`--frame must be a number, got ${rawFrame}`);
  const result = await openGraph(file, { browser: !rest.includes('--no-open'), node: flagValue('--node'), frame, lock: flagValue('--lock') });
  if (json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else console.log(`${result.url}${result.started ? '  (started Studio)' : ''}`);
}
