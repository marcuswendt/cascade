/**
 * Round 10, lane 1: the ContactSheet PNG through sharp, `--out` and `sweep`
 * writing an npy-backed result at full size, `sweep` not failing a node that
 * writes to a file prop, and what `--no-cache` says it does not reach.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { ImagePixels } from '../packages/contracts/src/index.js';
import { composeContactSheet } from '../packages/runtime/src/builtins/image/contactSheet.js';
import { canvasAvailable, installHeadlessCanvas } from '@/cli/headlessCanvas';
import { createSharpKernels } from '@/cli/sharpKernels';
import { mainHelp } from '@/cli/helpText';
import { npyBehind } from '@/cli/npyFinal';
import { runGraph } from '@/cli/runner';
import { parseSweepArgs, runSweep, writtenFile } from '@/cli/sweep';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
const temp = (name: string) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  roots.push(root);
  return root;
};

const raw = async (bytes: Uint8Array) => (await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true }));

describe('ContactSheet encode through sharp', () => {
  const ramp = (width: number, height: number): ImagePixels => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i += 1) data.set([(i * 7) % 256, (i * 13) % 256, (i * 3) % 256, 255], i * 4);
    return { width, height, data };
  };

  it('decodes to the same pixels as the canvas encoder and takes the host encoder when given', async (context) => {
    if (!(await canvasAvailable())) context.skip();
    const canvas = await installHeadlessCanvas();
    try {
      const options = { columns: 2, gap: 3, margin: 3, cellWidth: 60, background: [0.9, 0.9, 0.9, 1] };
      const images = [ramp(90, 60), ramp(40, 80), ramp(100, 100)];
      const skia = await composeContactSheet(images, options);
      const encodePng = vi.fn(createSharpKernels(async () => sharp).encodePng!);
      const fast = await composeContactSheet(images, { ...options, encodePng });
      expect(encodePng).toHaveBeenCalledTimes(1);
      const [a, b] = [await raw(skia.bytes), await raw(fast.bytes)];
      expect([a.info.width, a.info.height]).toEqual([b.info.width, b.info.height]);
      expect(a.data.equals(b.data)).toBe(true);
      expect(fast.layout).toEqual(skia.layout);
      // A host encoder that throws leaves the canvas encoder to answer.
      const fallback = await composeContactSheet(images, { ...options, encodePng: async () => { throw new Error('no sharp'); } });
      expect((await raw(fallback.bytes)).data.equals(a.data)).toBe(true);
    } finally {
      canvas.dispose();
    }
  });
});

/** A 1700 x 20 float32 RGB npy and its 1600 px preview PNG, with a handle node that returns them like upres does. */
function npyProject() {
  const root = temp('cascade-r10-npy-');
  const [width, height] = [1700, 20];
  const header = Buffer.from(`{'descr': '<f4', 'fortran_order': False, 'shape': (${height}, ${width}, 3), }`.padEnd(117, ' ') + '\n');
  const prefix = Buffer.concat([Buffer.from('\x93NUMPY\x01\x00', 'latin1'), Buffer.from([header.length & 255, header.length >> 8]), header]);
  const floats = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i += 1) floats.set([(i % width) / width, 0.5, 1], i * 3);
  fs.writeFileSync(path.join(root, 'big.npy'), Buffer.concat([prefix, Buffer.from(floats.buffer)]));
  fs.mkdirSync(path.join(root, 'nodes', 'Up'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Up', 'index.ts'), `
export const definition = { apiVersion: 1, runsOn: 'portable', capabilities: [], inputs: {}, outputs: { image: { kind: 'data', type: 'object' }, preview: { kind: 'data', type: 'image' } }, props: {} } as const;
export async function execute(context) {
  const preview = { path: 'preview.png', size: [1600, 19], channels: 'rgb', depth: 'u8', space: 'srgb' };
  context.outputs.image.set({ npy: 'big.npy', size: [${width}, ${height}], preview });
  context.outputs.preview.set(preview);
}
`);
  return { root, width, height, floats };
}

async function saveNpyProject(root: string) {
  await sharp({ create: { width: 1600, height: 19, channels: 3, background: '#808080' } }).png().toFile(path.join(root, 'preview.png'));
  const file = path.join(root, 'up.cascade');
  fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes: [{ id: 'up', module: 'project.Up' }], connections: [] }));
  return file;
}

describe('npy-backed results are saved at full size', () => {
  it('finds the npy behind a preview port', () => {
    const preview = { path: 'p.png' };
    expect(npyBehind(new Map<string, unknown>([['image', { npy: 'a.npy', preview }], ['preview', preview]]), 'preview')).toBe('a.npy');
    expect(npyBehind(new Map<string, unknown>([['preview', preview]]), 'preview')).toBeUndefined();
    expect(npyBehind(new Map<string, unknown>([['image', { npy: 'a.npy', preview: { path: 'other.png' } }], ['preview', preview]]), 'preview')).toBeUndefined();
  });

  it('run --out writes the 1700 px result, not the 1600 px preview', async () => {
    const { root, width, height, floats } = npyProject();
    const file = await saveNpyProject(root);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await runGraph({ file, out: 'stills', json: true });
    const { data, info } = await sharp(path.join(root, 'stills', 'up.png')).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([width, height]);
    // Rounded as the stages round a preview: x * 255 + 0.5, floored.
    expect([data[0], data[1], data[2]]).toEqual([0, 128, 255]);
    const x = 1234;
    expect(data[x * 3]).toBe(Math.floor(floats[x * 3]! * 255 + 0.5));
  }, 60_000);

  it('sweep writes the full-size cell', async (context) => {
    if (!(await canvasAvailable())) context.skip();
    const { root, width } = npyProject();
    const file = await saveNpyProject(root);
    const result = await runSweep(parseSweepArgs([file, 'up.x=1', '--node', 'up', '--out', path.join(root, 'sweep'), '--final']));
    expect(result.cells[0]!.error).toBeUndefined();
    expect((await sharp(result.cells[0]!.image!).metadata()).width).toBe(width);
  }, 60_000);
});

describe('sweep and a node that writes to a file prop', () => {
  it('finds an output-named file prop and nothing else', async () => {
    const root = temp('cascade-r10-written-');
    fs.writeFileSync(path.join(root, 'made.txt'), 'x');
    fs.writeFileSync(path.join(root, 'input.txt'), 'x');
    expect(await writtenFile({ out: 'made.txt', src: 'input.txt' }, 'w', [root])).toBe(path.join(root, 'made.txt'));
    expect(await writtenFile({ 'w.filename': 'made.txt', 'other.out': 'nope.txt' }, 'w', [root])).toBe(path.join(root, 'made.txt'));
    expect(await writtenFile({ src: 'input.txt' }, 'w', [root])).toBeUndefined();
    expect(await writtenFile({ out: 'missing.txt' }, 'w', [root])).toBeUndefined();
  });

  it('records a cell, not a failure, and the sweep completes', async () => {
    const root = temp('cascade-r10-writer-');
    fs.mkdirSync(path.join(root, 'nodes', 'Writer'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', 'Writer', 'index.ts'), `
import fs from 'node:fs';
export const definition = { apiVersion: 1, runsOn: 'server', capabilities: [], inputs: {}, outputs: { info: { kind: 'data', type: 'object' } }, props: { out: { type: 'string', default: '' } } } as const;
export async function execute(context) {
  fs.writeFileSync(context.props.out, 'written');
  context.outputs.info.set({ file: context.props.out });
}
`);
    const file = path.join(root, 'writer.cascade');
    fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes: [{ id: 'w', module: 'project.Writer' }], connections: [] }));
    const [a, b] = [path.join(root, 'a.txt'), path.join(root, 'b.txt')];
    const result = await runSweep(parseSweepArgs([file, `w.out=${a},${b}`, '--out', path.join(root, 'out')]));
    expect(result.cells.map((cell) => cell.error)).toEqual([undefined, undefined]);
    expect(result.status).toBe('completed');
    expect(result.cells.map((cell) => [cell.error, cell.file])).toEqual([[undefined, a], [undefined, b]]);
    expect(fs.readFileSync(b, 'utf8')).toBe('written');
  }, 60_000);
});

describe('--no-cache and a node own cache', () => {
  it('says in its help that it does not reach upres, and what does', () => {
    expect(mainHelp()).toMatch(/--no-cache[^\n]*Not a node's own cache \(upres: set its cacheMode=rebuild\)/);
  });
});
