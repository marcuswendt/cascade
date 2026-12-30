/**
 * `cascade edit <graph> [operations.json | -] --look <id>[,<id>]`
 *
 * One turn of picture work in one call: apply the operations as `cascade edit`
 * does (all or nothing, checked before saving), cook only the named nodes, and
 * put their images on one small labelled JPEG. What it prints is at most
 * `MAX_LINES` lines, because an agent pays for every line and every pixel.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectRoot } from '../../server/src/project.js';
import type { GraphEditOperation } from '../../packages/runtime/src/edit/index.js';
import { GraphFile } from './graphFile.js';
import { cookCells } from './locks/cook.js';
import { imageFiles, writeReviewSheet, type SheetTile } from './sweepSheet.js';

export const MAX_SHEET_BYTES = 40_000;
const MAX_LINES = 5;
const MAX_LINE_LENGTH = 300;
const QUALITIES = [80, 68, 55];

export interface EditLookResult {
  readonly file: string;
  readonly changed: boolean;
  readonly operations: number;
  /** Absent when no named node made an image. */
  readonly sheet?: { file: string; size: [number, number]; bytes: number };
  readonly cookMs: number;
  readonly cooked: string[];
  /** `node` is the one that broke (absent when the graph did not load); `looked` are the named nodes it cost. */
  readonly errors: { node?: string; looked: string[]; message: string }[];
}

/** Write `tiles` as one JPEG of at most `maxBytes`: lower the quality first, then the cell size. */
export async function writeSmallSheet(tiles: readonly SheetTile[], out: string, maxBytes = MAX_SHEET_BYTES): Promise<{ file: string; size: [number, number]; bytes: number }> {
  const { default: sharp } = await import('sharp');
  const widths = await Promise.all(tiles.map(async ({ file }) => (file ? (await sharp(file, { limitInputPixels: false }).metadata()).width ?? 0 : 0)));
  // Never enlarge past the widest image, but leave room for a label.
  let cell = Math.min(tiles.length === 1 ? 640 : 360, Math.max(160, ...widths));
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-look-'));
  try {
    for (;;) {
      const sheet = await writeReviewSheet(tiles, { out: path.join(scratch, 'sheet.png'), cellWidth: cell });
      for (const quality of QUALITIES) {
        const bytes = await sharp(sheet.file).flatten().jpeg({ quality, mozjpeg: true }).toBuffer();
        if (bytes.length > maxBytes) continue;
        await fs.mkdir(path.dirname(out), { recursive: true });
        await fs.writeFile(out, bytes);
        return { file: out, size: sheet.size, bytes: bytes.length };
      }
      if (cell <= 24) throw new Error(`${tiles.length} images do not fit one ${Math.round(maxBytes / 1000)} KB sheet; name fewer nodes in --look`);
      cell = Math.max(24, Math.round(cell * 0.8));
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

/** The named ids, refusing one the graph does not have. */
function lookIds(value: string): string[] {
  const ids = [...new Set(value.split(',').map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) throw new Error('--look needs at least one node id: --look <id>[,<id>]');
  return ids;
}

async function editAndLook(file: string, operations: readonly GraphEditOperation[] | undefined, look: string): Promise<EditLookResult> {
  const ids = lookIds(look);
  const graph = await GraphFile.open(file);
  let changed = false;
  if (operations) {
    const outcome = await graph.applyAll(operations, { requireNodes: ids });
    changed = outcome.changed;
    for (const warning of outcome.warnings) console.warn(warning);
  } else graph.requireNodes(ids);

  const project = ProjectRoot.forGraph(graph.file);
  const tiles: SheetTile[] = [];
  const cooked: string[] = [];
  const errors: EditLookResult['errors'] = [];
  const fail = (looked: string, message: string, node?: string) => {
    const same = errors.find((error) => error.node === node && error.message === message);
    if (same) same.looked.push(looked);
    else errors.push({ ...(node ? { node } : {}), looked: [looked], message });
  };

  // Project nodes read relative paths from the working directory, as under `cascade look`.
  const cwd = process.cwd();
  process.chdir(project.root);
  const started = performance.now();
  let cookMs: number;
  try {
    // One runtime for every named node: a shared upstream cooks once, and one failure does not hide the others.
    const session = await cookCells(graph.file, graph.document, ids[0]!);
    try {
      for (const id of ids) {
        try {
          const { outputs } = await session.cook({}, id);
          const found = imageFiles(project, outputs);
          if (!found.length) fail(id, `made no image (outputs: ${[...outputs.keys()].join(', ') || 'none'})`, id);
          else cooked.push(id);
          for (const image of found) tiles.push({ file: image.file, label: found.length > 1 ? `${id}.${image.port}` : id });
        } catch (error) {
          fail(id, error instanceof Error ? error.message : String(error), session.failedNode());
        }
      }
    } finally { await session.close(); }
    cookMs = Math.round(performance.now() - started);
  } finally { process.chdir(cwd); }

  const out = path.join(project.root, '.cascade', 'looks', `${path.basename(graph.file, '.cascade')}.jpg`);
  // A sheet left by an earlier look would pass for this one.
  if (!tiles.length) await fs.rm(out, { force: true });
  return {
    file: graph.file, changed, operations: operations?.length ?? 0,
    ...(tiles.length ? { sheet: await writeSmallSheet(tiles, out) } : {}),
    cookMs, cooked, errors,
  };
}

/** `blur: message (needed by look)`, or the named nodes when no single node broke. */
const errorText = ({ node, looked, message }: EditLookResult['errors'][number]) => {
  const others = looked.filter((id) => id !== node);
  return node ? `${node}${others.length ? ` (needed by ${others.join(', ')})` : ''}: ${message}` : `${looked.join(', ')}: ${message}`;
};

const oneLine = (text: string) => {
  const flat = text.replace(/\s*\n\s*/g, ' | ').trim();
  return flat.length > MAX_LINE_LENGTH ? `${flat.slice(0, MAX_LINE_LENGTH - 3)}...` : flat;
};

/** The report, at most `MAX_LINES` lines: errors before warnings, and a count of what did not fit. */
export function lookLines(result: EditLookResult, warnings: readonly string[]): string[] {
  const total = result.cooked.length + result.errors.reduce((sum, { looked }) => sum + looked.length, 0);
  const edited = result.operations ? `; ${result.operations} operations ${result.changed ? 'saved' : 'changed nothing'}` : '';
  const lines = [
    result.sheet ? `sheet: ${result.sheet.file} (${result.sheet.size.join('x')}, ${(result.sheet.bytes / 1000).toFixed(1)} KB)` : 'sheet: none',
    `cooked ${result.cooked.length} of ${total} nodes in ${(result.cookMs / 1000).toFixed(1)} s${edited}`,
  ];
  const notes = [
    ...result.errors.map((error) => `error: ${errorText(error)}`),
    ...[...new Set(warnings)].map((warning) => `warning: ${warning}`),
  ].map(oneLine);
  const room = MAX_LINES - lines.length;
  if (notes.length <= room) return [...lines, ...notes];
  return [...lines, ...notes.slice(0, room - 1), `(${notes.length - room + 1} more; cascade check and cascade run show all)`];
}

/** The text command: whatever the nodes print is held back, so the report stays short. */
export async function runEditLook(file: string, operations: readonly GraphEditOperation[] | undefined, look: string, json: boolean): Promise<EditLookResult> {
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const warnings: string[] = [];
  let result: EditLookResult;
  if (!json) {
    console.log = console.info = console.error = () => {};
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  }
  try { result = await editAndLook(file, operations, look); }
  finally { Object.assign(console, original); }
  if (json) {
    for (const error of result.errors) console.error(errorText(error));
  } else for (const line of lookLines(result, warnings)) console.log(line);
  if (result.errors.length) process.exitCode = 1;
  return result;
}
