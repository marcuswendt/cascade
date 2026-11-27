/**
 * `cascade look <graph> [--out <png>]`
 *
 * "Show me what this graph makes": cook it once and put every image any node
 * produced on one sheet, each labelled with its node id (and port when a node
 * has several). The JSON lists the same images with absolute paths, sizes and
 * Measure's headline numbers, so an agent can find the node where the picture
 * went wrong without opening a file. One cook, one sheet, instead of an
 * `ls .generated` and a viewer per image.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ProjectRoot } from '../../server/src/project.js';
import { cookNode } from './locks/cook.js';
import { imageFiles, measureFile, writeReviewSheet, type SheetTile } from './sweepSheet.js';

const DEFAULT_MAX = 36;

export const LOOK_USAGE = `cascade look <graph> [--out <png>] [--frame <n>] [--cell <px>] [--columns <n>] [--max <n>] [--json]

  Cook the graph once and write one review sheet of every image output, each
  labelled with its node id. Default sheet: <project>/.cascade/looks/<graph>.png.
  --cell <px>   Sheet cell width (default 320; 0 = each image at its own size)
  --max <n>     At most this many images on the sheet (default ${DEFAULT_MAX}); all are listed in --json`;

export interface LookOptions {
  readonly graph: string;
  readonly out?: string;
  readonly frame?: number;
  readonly cell?: number;
  readonly columns?: number;
  readonly max: number;
  readonly json: boolean;
}

export function parseLookArgs(args: readonly string[]): LookOptions {
  const valueFlags = new Set(['--out', '--frame', '--cell', '--columns', '--max']);
  const values: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (valueFlags.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value. ${LOOK_USAGE.split('\n')[0]}`);
      values[arg] = value;
      index += 1;
    } else if (arg === '--json') json = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}. Options: --out --frame --cell --columns --max --json`);
    else positional.push(arg);
  }
  if (positional.length !== 1) throw new Error(`cascade look needs one graph file: ${LOOK_USAGE.split('\n')[0]}`);
  const number = (flag: string): number | undefined => {
    if (values[flag] === undefined) return undefined;
    const parsed = Number(values[flag]);
    if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${flag} needs a number, got "${values[flag]}"`);
    return parsed;
  };
  return {
    graph: positional[0]!, out: values['--out'], frame: number('--frame'), cell: number('--cell'), columns: number('--columns'),
    max: number('--max') || DEFAULT_MAX, json,
  };
}

export interface LookImage {
  readonly node: string;
  readonly port: string;
  readonly file: string;
  /** Other nodes that hold the same file (a pass-through). */
  readonly also?: string[];
  readonly size?: [number, number];
  readonly mean?: number;
  readonly foreground?: { fraction: number; bbox: number[] };
  readonly onSheet: boolean;
}

export interface LookResult {
  readonly status: 'completed';
  readonly graph: string;
  readonly sheet: { file: string; size: [number, number]; columns: number; rows: number; cell: [number, number] };
  readonly images: LookImage[];
  readonly timings: { startupMs: number; cookMs: number; sheetMs: number; totalMs: number };
}

export async function runLook(options: LookOptions): Promise<LookResult> {
  const startupMs = Math.round(process.uptime() * 1000);
  const started = performance.now();
  const graphFile = path.resolve(options.graph);
  let document: any;
  try {
    document = JSON.parse(await fs.readFile(graphFile, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${graphFile}: ${error instanceof Error ? error.message : error}`);
  }
  const project = new ProjectRoot(path.dirname(graphFile));
  // Project nodes read relative paths (assets/...) from the working directory, as under `cascade run` in the project.
  const outputBase = process.cwd();
  process.chdir(project.root);
  let cooked: Awaited<ReturnType<typeof cookNode>>;
  try { cooked = await cookNode(graphFile, document, '', { frame: options.frame }); }
  finally { process.chdir(outputBase); }
  const cookMs = Math.round(performance.now() - started);

  // Graph order; a file two nodes share is shown once under the first node's name.
  const order: string[] = (document.nodes ?? []).map((node: { id: string }) => String(node.id));
  const byFile = new Map<string, { node: string; port: string; label: string; also: string[] }>();
  for (const id of order) {
    const found = imageFiles(project, cooked.all?.get(id) ?? new Map());
    for (const { port, file } of found) {
      const label = found.length > 1 ? `${id}.${port}` : id;
      const seen = byFile.get(file);
      if (seen) seen.also.push(label);
      else byFile.set(file, { node: id, port, label, also: [] });
    }
  }
  if (!byFile.size) throw new Error(`No node of ${path.basename(graphFile)} made a raster image (png, jpeg, webp). Give the graph an image node, or cook it with cascade run`);

  const entries = [...byFile.entries()];
  const shown = entries.slice(0, options.max);
  const tiles: SheetTile[] = shown.map(([file, entry]) => ({ file, label: [entry.label, ...entry.also.map((name) => `= ${name}`)].join('\n') }));
  const sheetStarted = performance.now();
  const out = path.resolve(options.out ?? path.join(project.root, '.cascade', 'looks', `${path.basename(graphFile).replace(/\.cascade$/, '')}.png`));
  const sheet = await writeReviewSheet(tiles, { out, columns: options.columns, cellWidth: options.cell ?? 320 });
  const sheetMs = Math.round(performance.now() - sheetStarted);

  const images: LookImage[] = [];
  for (const [index, [file, entry]] of entries.entries()) {
    const measured = await measureFile(file);
    images.push({
      node: entry.node, port: entry.port, file, ...(entry.also.length ? { also: entry.also } : {}),
      ...(measured ? { size: measured.size, mean: measured.mean, foreground: { fraction: measured.foreground.fraction, bbox: measured.foreground.bbox } } : {}),
      onSheet: index < options.max,
    });
  }
  return { status: 'completed', graph: graphFile, sheet, images, timings: { startupMs, cookMs, sheetMs, totalMs: Math.round(performance.now() - started) } };
}

export async function runLookCommand(args: readonly string[]): Promise<void> {
  const options = parseLookArgs(args);
  const result = await runLook(options);
  if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else {
    console.log(`Looked at ${result.images.length} images in ${(result.timings.totalMs / 1000).toFixed(1)} s`);
    console.log(`Sheet: ${result.sheet.file} (${result.sheet.size.join('x')})`);
    for (const image of result.images) console.log(`  ${image.node}${image.port === 'image' ? '' : `.${image.port}`}  ${image.size?.join('x') ?? '?'}  ${image.file}${image.onSheet ? '' : '  (not on sheet)'}`);
  }
}
