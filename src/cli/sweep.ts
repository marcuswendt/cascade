/**
 * `cascade sweep <graph> <node>.<prop>=a,b,c [<node>.<prop>=...]`
 *
 * One call for the loop that used to be a shell `for` over `cascade set` and
 * `run`, or a Python script that adds variants to the graph file: every
 * combination of the listed values is cooked with the values applied to an
 * in-memory copy of the graph (the file is never written), each result is
 * copied out, and one labelled sheet and a JSON manifest are written. The
 * manifest holds absolute paths, the numbers of each cell (size, brightness,
 * the box of what is not background) and the timings, so an agent can answer
 * "which one is right?" from the JSON without opening a picture.
 *
 * Preview by default: the output node's `size` (or `width` and `height`) is
 * scaled to fit `--size` pixels (512), unless a value for it is given in the
 * sweep or `--final` is. Other cost props are swept or fixed like any other:
 * `close.sheets=48` with one value applies to every cell and is not labelled.
 * Cells cook one after another in this process, so stage and image caches are
 * shared between cells and with the last `cascade run`.
 */
import fs from 'node:fs/promises';
import { projectRootOf } from '../../server/src/derivatives.js';
import path from 'node:path';
import { ProjectRoot } from '../../server/src/project.js';
import { cookCells } from './locks/cook.js';
import { moduleDefinitions, moduleId } from './projectRuntime.js';
import { npyBehind, npyFile, writeNpyPng } from './npyFinal.js';
import { imageFiles, measureFile, writeReviewSheet, type SheetTile } from './sweepSheet.js';

const DEFAULT_MAX = 64;
const DEFAULT_PREVIEW = 512;

export const SWEEP_USAGE = `cascade sweep <graph> <node>.<prop>=<a,b,c> [<node>.<prop>=<a,b>]... [options]

  Cook every combination of the listed values (the first listed varies slowest)
  without editing the graph, and write one labelled sheet and a manifest.
  A prop with a single value is fixed for every cell: close.sheets=48.
  Vectors: close.size=[256,256]. Words: blend.mode=add,screen.

  --node <id>      The node whose image goes on the sheet (default: the first swept node)
  --out <dir>      Where the sheet, the cell images and manifest.json go
                   (default <project>/.cascade/sweeps/<graph>-<time>)
  --frame <n>      Cook a timeline graph at this frame
  --final          Full size: leave the node's size alone (default: preview, see --size). A cached result is used only when everything it was made from is known and unchanged
  --no-cache       Cook every node, Cache nodes included: do not read or write the per-node cache beside the graph (not a node's own cache: upres needs cacheMode=rebuild;
                   not the Python stage cache: CASCADE_STAGE_CACHE=off)
  --size <px>      Preview: scale the node's size so its long edge is this (default ${DEFAULT_PREVIEW})
  --cell <px>      Sheet cell width (default 360; 0 = each image at its own size)
  --columns <n>    Sheet columns (default: the last swept prop's value count)
  --max <n>        Allow more than ${DEFAULT_MAX} cells
  --json           Print the manifest as JSON`;

export interface SweepAxis {
  readonly node: string;
  readonly prop: string;
  readonly values: readonly unknown[];
}

export interface SweepOptions {
  readonly graph: string;
  readonly axes: readonly SweepAxis[];
  readonly node?: string;
  readonly out?: string;
  readonly frame?: number;
  readonly final: boolean;
  readonly size: number;
  readonly cell?: number;
  readonly columns?: number;
  readonly max: number;
  readonly json: boolean;
}

/** `0,45,90`, `[1,2],[3,4]` or `add,screen`: JSON when it parses, else words. */
export function parseSweepValues(text: string): unknown[] {
  try {
    const parsed = JSON.parse(`[${text}]`);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* words */ }
  return text.split(',').map((word) => word.trim()).filter((word) => word.length > 0);
}

export function parseSweepArgs(args: readonly string[]): SweepOptions {
  const valueFlags = new Set(['--node', '--out', '--frame', '--size', '--cell', '--columns', '--max']);
  const values: Record<string, string> = {};
  const positional: string[] = [];
  let final = false;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (valueFlags.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value. ${SWEEP_USAGE.split('\n')[0]}`);
      values[arg] = value;
      index += 1;
    } else if (arg === '--final') final = true;
    else if (arg === '--json') json = true;
    else if (arg === '--no-cache') process.env.CASCADE_NO_CACHE = '1';
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}. Options: --node --out --frame --final --size --cell --columns --max --no-cache --json`);
    else positional.push(arg);
  }
  const [graph, ...specs] = positional;
  if (!graph || !specs.length) throw new Error(`cascade sweep needs a graph and at least one <node>.<prop>=<a,b,c>, for example: cascade sweep g.cascade close.yaw=0,45,90`);
  const number = (flag: string): number | undefined => {
    if (values[flag] === undefined) return undefined;
    const parsed = Number(values[flag]);
    if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${flag} needs a number, got "${values[flag]}"`);
    return parsed;
  };
  const axes = specs.map((spec): SweepAxis => {
    const equals = spec.indexOf('=');
    const target = equals < 0 ? '' : spec.slice(0, equals);
    const dot = target.lastIndexOf('.');
    if (dot <= 0 || dot === target.length - 1) throw new Error(`"${spec}" is not <node>.<prop>=<a,b,c> (for example close.yaw=0,45,90)`);
    const list = parseSweepValues(spec.slice(equals + 1));
    if (!list.length) throw new Error(`"${spec}" has no values after the =`);
    return { node: target.slice(0, dot), prop: target.slice(dot + 1), values: list };
  });
  const seen = new Set<string>();
  for (const axis of axes) {
    const key = `${axis.node}.${axis.prop}`;
    if (seen.has(key)) throw new Error(`${key} is listed twice; give its values once, comma separated`);
    seen.add(key);
  }
  return {
    graph,
    axes,
    node: values['--node'],
    out: values['--out'],
    frame: number('--frame'),
    final,
    size: number('--size') || DEFAULT_PREVIEW,
    cell: number('--cell'),
    columns: number('--columns'),
    max: number('--max') || DEFAULT_MAX,
    json,
  };
}

export interface SweepStep {
  /** `node.prop` to its value for this cell, every axis (fixed ones too). */
  readonly set: Record<string, unknown>;
  /** Only the axes with more than one value: what makes this cell different. */
  readonly varied: Record<string, unknown>;
}

/** The cartesian product; the first axis varies slowest. */
export function sweepSteps(axes: readonly SweepAxis[]): SweepStep[] {
  let steps: SweepStep[] = [{ set: {}, varied: {} }];
  for (const axis of axes) {
    const key = `${axis.node}.${axis.prop}`;
    steps = steps.flatMap((step) => axis.values.map((value) => ({
      set: { ...step.set, [key]: value },
      varied: axis.values.length > 1 ? { ...step.varied, [key]: value } : step.varied,
    })));
  }
  return steps;
}

const show = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));

/** One label line per varied prop; the node id is dropped when every varied prop is on the same node. */
export function sweepLabel(index: number, varied: Record<string, unknown>): string {
  const keys = Object.keys(varied);
  const nodes = new Set(keys.map((key) => key.slice(0, key.lastIndexOf('.'))));
  return [`#${index + 1}`, ...keys.map((key) => `${nodes.size === 1 ? key.slice(key.lastIndexOf('.') + 1) : key} ${show(varied[key])}`)].join('\n');
}

function suggest(word: string, choices: readonly string[]): string {
  const lower = word.toLowerCase();
  const close = choices.filter((choice) => choice.toLowerCase().includes(lower) || lower.includes(choice.toLowerCase()) || distance(choice.toLowerCase(), lower) <= 2);
  return close.length ? ` Did you mean ${close.slice(0, 3).map((choice) => `"${choice}"`).join(' or ')}?` : '';
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** A prop's value as set in the graph: a `{ value, expression }` is its value. */
function plain(value: unknown): unknown {
  return value && typeof value === 'object' && !Array.isArray(value) && 'value' in (value as object) ? (value as { value: unknown }).value : value;
}

/** The preview-size overrides for the output node: its `size`, or `width` and `height`, scaled to the long edge. */
export function previewOverrides(
  node: { props?: Record<string, unknown> },
  defaults: Record<string, unknown>,
  longEdge: number,
  fixed: ReadonlySet<string>,
  nodeId: string,
): Record<string, unknown> {
  const read = (name: string) => plain(node.props?.[name] ?? defaults[name]);
  const overrides: Record<string, unknown> = {};
  const size = read('size');
  if (Array.isArray(size) && size.length === 2 && size.every((n) => typeof n === 'number' && n > 0) && !fixed.has(`${nodeId}.size`)) {
    const long = Math.max(size[0] as number, size[1] as number);
    if (long > longEdge) overrides[`${nodeId}.size`] = size.map((n) => Math.max(1, Math.round((n as number) * longEdge / long)));
    return overrides;
  }
  const width = read('width');
  const height = read('height');
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 && !fixed.has(`${nodeId}.width`) && !fixed.has(`${nodeId}.height`)) {
    const long = Math.max(width, height);
    if (long > longEdge) {
      overrides[`${nodeId}.width`] = Math.max(1, Math.round(width * longEdge / long));
      overrides[`${nodeId}.height`] = Math.max(1, Math.round(height * longEdge / long));
    }
  }
  return overrides;
}

const SHEET_RASTER = /\.(png|jpe?g|webp)$/i;

/** The file a node wrote through one of its string props (`out`, `filename`): a path-like value, bare or as `<node>.<prop>`, that exists once the cook succeeded (a cache hit leaves the file from the earlier cook). */
export async function writtenFile(props: Record<string, unknown>, node: string, bases: readonly string[]): Promise<string | undefined> {
  for (const [key, value] of Object.entries(props)) {
    // Only an output-named prop (out, outPath, filename, dest...): an input path that exists is not a result.
    if (typeof value !== 'string' || !/\.[a-z0-9]{2,5}$/i.test(value) || value.includes('\n') || (key.includes('.') && !key.startsWith(`${node}.`))) continue;
    if (!/^(out|output|file|filename|dest|destination|save)/i.test(key.replace(`${node}.`, ''))) continue;
    for (const base of bases) {
      const file = path.resolve(base, value);
      const stat = await fs.stat(file).catch(() => null);
      if (stat?.isFile()) return file;
    }
  }
  return undefined;
}

export interface SweepCell {
  readonly index: number;
  readonly label: string;
  readonly set: Record<string, unknown>;
  readonly image?: string;
  /** A non-image file the node wrote through a file prop: the cell made it, so it is not a failure. */
  readonly file?: string;
  readonly cookMs: number;
  /** A hash of the decoded pixels: two cells with the same one are the same picture. */
  readonly pixels?: string;
  readonly size?: [number, number];
  readonly mean?: number;
  readonly foreground?: { fraction: number; bbox: number[] };
  readonly error?: string;
}

export interface SweepResult {
  readonly status: 'completed' | 'partial' | 'failed';
  readonly graph: string;
  readonly node: string;
  readonly frame?: number;
  readonly preview: { on: boolean; overrides: Record<string, unknown> };
  readonly axes: { target: string; values: readonly unknown[] }[];
  readonly count: number;
  readonly sheet?: { file: string; size: [number, number]; columns: number; rows: number; cell: [number, number] };
  readonly manifest: string;
  readonly directory: string;
  readonly cells: SweepCell[];
  readonly warnings?: readonly string[];
  readonly timings: { startupMs: number; cookMs: number; sheetMs: number; totalMs: number };
}

export async function runSweep(options: SweepOptions): Promise<SweepResult> {
  // Process start to now: what the node runtime and this module cost before the first cook.
  const startupMs = Math.round(process.uptime() * 1000);
  const started = performance.now();
  const graphFile = path.resolve(options.graph);
  // Project nodes read relative paths (assets/...) from the working directory, as under `cascade run` in the project.
  const outputBase = process.cwd();
  process.chdir(projectRootOf(graphFile));
  // A final uses a cached result only when everything behind it is known, as `render --final` does.
  const before = process.env.CASCADE_FINAL;
  if (options.final) process.env.CASCADE_FINAL = '1';
  try { return await sweepIn({ ...options, ...(options.out ? { out: path.resolve(options.out) } : {}) }, graphFile, startupMs, started); }
  finally {
    process.chdir(outputBase);
    if (before === undefined) delete process.env.CASCADE_FINAL;
    else process.env.CASCADE_FINAL = before;
  }
}

async function sweepIn(options: SweepOptions, graphFile: string, startupMs: number, started: number): Promise<SweepResult> {
  let document: any;
  try {
    document = JSON.parse(await fs.readFile(graphFile, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${graphFile}: ${error instanceof Error ? error.message : error}`);
  }
  const nodes: any[] = Array.isArray(document.nodes) ? document.nodes : [];
  const ids = nodes.map((node) => String(node.id));
  const nodeFor = (id: string, flag: string) => {
    const node = nodes.find((candidate) => candidate.id === id);
    if (!node) throw new Error(`${flag}: no node "${id}" in ${path.basename(graphFile)}.${suggest(id, ids)} Nodes: ${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ', ...' : ''}`);
    return node;
  };
  const target = options.node ?? options.axes[0]!.node;
  nodeFor(target, options.node ? '--node' : `${options.axes[0]!.node}.${options.axes[0]!.prop}`);

  const modules = [...new Set([...options.axes.map((axis) => axis.node), target])].map((id) => moduleId(nodeFor(id, id)));
  const definitions = await moduleDefinitions(graphFile, modules);
  for (const axis of options.axes) {
    const node = nodeFor(axis.node, `${axis.node}.${axis.prop}`);
    const props = Object.keys(definitions.get(moduleId(node))?.props ?? {});
    if (props.length && !props.includes(axis.prop)) {
      throw new Error(`${axis.node}.${axis.prop}: ${moduleId(node)} has no prop "${axis.prop}".${suggest(axis.prop, props)} Props: ${props.slice(0, 24).join(', ')}`);
    }
  }

  const steps = sweepSteps(options.axes);
  if (steps.length > options.max) {
    throw new Error(`This sweep is ${steps.length} cells (${options.axes.map((axis) => axis.values.length).join(' x ')}); the cap is ${options.max}. Narrow a list, or pass --max ${steps.length}`);
  }

  const fixed = new Set(options.axes.map((axis) => `${axis.node}.${axis.prop}`));
  const targetDefaults = Object.fromEntries(Object.entries(definitions.get(moduleId(nodeFor(target, target)))?.props ?? {}).map(([name, spec]) => [name, (spec as { default?: unknown }).default]));
  const previewSet = options.final ? {} : previewOverrides(nodeFor(target, target), targetDefaults, options.size, fixed, target);

  const project = ProjectRoot.forGraph(graphFile);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const directory = path.resolve(options.out ?? path.join(project.root, '.cascade', 'sweeps', `${path.basename(graphFile).replace(/\.cascade$/, '')}-${stamp}`));
  await fs.mkdir(directory, { recursive: true });

  const cells: SweepCell[] = [];
  const tiles: SheetTile[] = [];
  const cookStarted = performance.now();
  const session = await cookCells(graphFile, document, target, { frame: options.frame });
  try {
    for (const [index, step] of steps.entries()) {
      const label = sweepLabel(index, step.varied);
      const cellStarted = performance.now();
      try {
        const cooked = await session.cook({ ...previewSet, ...step.set });
        const [found] = imageFiles(project, cooked.outputs);
        const behind = found ? npyBehind(cooked.outputs, found.port) : undefined;
        // A node that writes its result to a file prop makes no image output; the file it wrote is the cell.
        const written = found ? undefined : await writtenFile({ ...nodeFor(target, target).props, ...step.set }, target, [project.root]);
        if (written && !SHEET_RASTER.test(written)) {
          cells.push({ index: index + 1, label: label.replace(/\n/g, '  '), set: step.set, file: written, cookMs: Math.round(performance.now() - cellStarted) });
          tiles.push({ file: null, label: `${label}\n${path.basename(written)}` });
          continue;
        }
        const made = found ?? (written ? { port: 'file', file: written } : undefined);
        if (!made) throw new Error(`node "${target}" made no raster image (outputs: ${[...cooked.outputs.keys()].join(', ') || 'none'}); pass --node <id> for a node that outputs an image`);
        const stem = path.join(directory, String(index + 1).padStart(2, '0'));
        // An npy-backed result (upres) is written at its full size, not as the 1600 px preview.
        const full = behind && (await writeNpyPng(npyFile(project.root, behind), `${stem}.png`, 1600).catch(() => null));
        const copy = full ? `${stem}.png` : `${stem}${path.extname(made.file).toLowerCase()}`;
        if (!full) await fs.copyFile(made.file, copy);
        const measured = await measureFile(copy);
        cells.push({
          index: index + 1, label: label.replace(/\n/g, '  '), set: step.set, image: copy, cookMs: Math.round(performance.now() - cellStarted),
          ...(measured ? { pixels: measured.pixels, size: measured.size, mean: measured.mean, foreground: { fraction: measured.foreground.fraction, bbox: measured.foreground.bbox } } : {}),
        });
        tiles.push({ file: copy, label });
      } catch (error) {
        cells.push({ index: index + 1, label: label.replace(/\n/g, '  '), set: step.set, cookMs: Math.round(performance.now() - cellStarted), error: error instanceof Error ? error.message : String(error) });
        tiles.push({ file: null, label: `${label}\nfailed` });
      }
  }
  } finally { await session.close(); }
  const cookMs = Math.round(performance.now() - cookStarted);

  const sheetStarted = performance.now();
  const last = options.axes[options.axes.length - 1]!;
  const columns = options.columns || (options.axes.length > 1 && last.values.length > 1 && last.values.length <= 8 ? last.values.length : undefined);
  const made = cells.filter((cell) => !cell.error).length;
  const sheet = cells.some((cell) => cell.image) ? await writeReviewSheet(tiles, { out: path.join(directory, 'sheet.png'), columns, cellWidth: options.cell }) : undefined;
  const sheetMs = Math.round(performance.now() - sheetStarted);

  const alike = [...new Set(cells.flatMap((cell) => cell.pixels ?? []))].map((pixels) => cells.filter((cell) => cell.pixels === pixels)).filter((group) => group.length > 1);
  const warnings = alike.map((group) => `These variants are identical, pixel for pixel: ${group.map((cell) => cell.label).join('; ')}`);
  const manifest = path.join(directory, 'manifest.json');
  const result: SweepResult = {
    status: made === cells.length ? 'completed' : made ? 'partial' : 'failed',
    graph: graphFile,
    node: target,
    ...(options.frame === undefined ? {} : { frame: options.frame }),
    preview: { on: !options.final, overrides: previewSet },
    axes: options.axes.map((axis) => ({ target: `${axis.node}.${axis.prop}`, values: axis.values })),
    count: cells.length,
    ...(sheet ? { sheet } : {}),
    manifest,
    directory,
    cells,
    ...(warnings.length ? { warnings } : {}),
    timings: { startupMs, cookMs, sheetMs, totalMs: Math.round(performance.now() - started) },
  };
  await fs.writeFile(manifest, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export async function runSweepCommand(args: readonly string[]): Promise<void> {
  const options = parseSweepArgs(args);
  const result = await runSweep(options);
  if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else {
    const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
    console.log(`Swept ${result.count} cells of "${result.node}" in ${seconds(result.timings.totalMs)} (startup ${seconds(result.timings.startupMs)}, cooking ${seconds(result.timings.cookMs)})${result.preview.on && Object.keys(result.preview.overrides).length ? `, preview ${JSON.stringify(result.preview.overrides)}; --final for full size` : ''}`);
    if (result.sheet) console.log(`Sheet: ${result.sheet.file} (${result.sheet.size.join('x')}, ${result.sheet.columns} columns)`);
    for (const cell of result.cells) console.log(`  ${cell.index}. ${cell.label}  ${cell.image ?? cell.file ?? `FAILED: ${cell.error}`}`);
    for (const warning of result.warnings ?? []) console.log(`Warning: ${warning}`);
    console.log(`Manifest: ${result.manifest}`);
  }
  if (result.status === 'failed') process.exitCode = 1;
}
