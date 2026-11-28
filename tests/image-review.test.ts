/**
 * Review nodes (lane A, 27 Nov): ContactSheet grown to cover the project sheet
 * nodes, `Measure` and `Diff`. The maths is pure and tested on small pixel
 * arrays; the sheet is drawn through the headless canvas and checked against a
 * golden (a label-free sheet, since label glyphs depend on the machine's fonts)
 * and by sampling pixels; the nodes run through `cookNode` like `cascade run`.
 */
import { afterEach, describe, expect, it, type TestContext } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { ImagePixels } from '../packages/contracts/src/index.js';
import { composeContactSheet, contactSheetLayout, parseItems } from '../packages/runtime/src/builtins/image/contactSheet.js';
import { measurePixels } from '../packages/runtime/src/builtins/image/measure.js';
import { changedFrames, comparePixels, heatmapPixels } from '../packages/runtime/src/builtins/image/diff.js';
import { canvasAvailable, installHeadlessCanvas } from '@/cli/headlessCanvas';
import { cookNode } from '@/cli/locks/cook';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function needsCanvas(context: TestContext): Promise<void> {
  if (!(await canvasAvailable())) context.skip();
}

function solid(width: number, height: number, rgba: readonly number[]): ImagePixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) data.set(rgba, index * 4);
  return { width, height, data };
}

/** A black field with a white box [x0, y0, x1, y1). */
function box(width: number, height: number, [x0, y0, x1, y1]: number[]): ImagePixels {
  const pixels = solid(width, height, [0, 0, 0, 255]);
  for (let y = y0!; y < y1!; y += 1) for (let x = x0!; x < x1!; x += 1) pixels.data.set([255, 255, 255, 255], (y * width + x) * 4);
  return pixels;
}

describe('ContactSheet layout, grown', () => {
  it('covers a cell and crops the overflow evenly', () => {
    const layout = contactSheetLayout([[200, 100], [100, 200]], { gap: 0, cellWidth: 100, aspect: 1, fit: 'cover' });
    expect(layout).toMatchObject({ cell: [100, 100], width: 200, height: 100 });
    expect(layout.cells[0]).toMatchObject({ x: 0, y: 0, width: 100, height: 100, source: [50, 0, 100, 100] });
    expect(layout.cells[1]).toMatchObject({ x: 100, width: 100, height: 100, source: [0, 50, 100, 100] });
  });

  it('takes a margin apart from the gap, and a cell aspect', () => {
    const layout = contactSheetLayout([[40, 40], [40, 40]], { gap: 10, margin: 0, cellWidth: 40, aspect: 0.8, labelHeight: 5 });
    expect(layout).toMatchObject({ cell: [40, 50], width: 90, height: 55 });
    expect(contactSheetLayout([[10, 10]], { gap: 8 }).width).toBe(26);
    expect(contactSheetLayout([[10, 10]], { gap: 8, margin: 0 }).width).toBe(10);
  });

  it('reads items as label|path lines with a base folder', () => {
    expect(parseItems('v1|a.png\n\nv2=/abs/b.png\nplain.png', '/root/')).toEqual([
      { label: 'v1', path: '/root/a.png' },
      { label: 'v2', path: '/abs/b.png' },
      { label: '', path: '/root/plain.png' },
    ]);
    expect(parseItems('x|a.png', '')).toEqual([{ label: 'x', path: 'a.png' }]);
  });
});

describe('ContactSheet drawing', () => {
  it('draws a gapless cover grid, a blank cell for a missing image, the same bytes each run', async (context) => {
    await needsCanvas(context);
    const canvas = await installHeadlessCanvas();
    try {
      const red = solid(8, 4, [255, 0, 0, 255]);
      const blue = solid(4, 8, [0, 0, 255, 255]);
      const options = { columns: 3, gap: 0, margin: 0, cellWidth: 8, aspect: 1, fit: 'cover' as const, background: [0, 1, 0, 1] };
      const first = await composeContactSheet([red, null, blue], options);
      const again = await composeContactSheet([red, null, blue], options);
      expect(Buffer.from(first.bytes).equals(Buffer.from(again.bytes))).toBe(true);
      expect(first.layout).toMatchObject({ width: 24, height: 8, columns: 3, rows: 1 });
      const { data, info } = await sharp(first.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([24, 8]);
      const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 3)];
      expect(at(4, 4)).toEqual([255, 0, 0]);
      expect(at(12, 4)).toEqual([0, 255, 0]);
      expect(at(20, 4)).toEqual([0, 0, 255]);
      // The golden: a label-free sheet, exact.
      const golden = path.join(import.meta.dirname, 'fixtures/image-golden/contact-sheet-cover.png');
      if (!fs.existsSync(golden)) fs.writeFileSync(golden, first.bytes);
      const expected = await sharp(golden).ensureAlpha().raw().toBuffer();
      expect(Buffer.from(data).equals(expected)).toBe(true);
    } finally {
      canvas.dispose();
    }
  });

  it('shrinks a big held source to its cell before drawing: same layout, a sheet close to the unshrunk one, small sources untouched', async (context) => {
    await needsCanvas(context);
    const canvas = await installHeadlessCanvas();
    try {
      const big = solid(1200, 800, [200, 40, 40, 255]);
      for (let y = 0; y < 800; y += 1) for (let x = 0; x < 1200; x += 1) big.data[(y * 1200 + x) * 4 + 2] = (x * 255) / 1200;
      const small = solid(30, 20, [10, 200, 10, 255]);
      const options = { columns: 2, gap: 4, margin: 4, cellWidth: 100, fit: 'contain' as const, background: [1, 1, 1, 1] };
      const asked: [number, number][] = [];
      const shrink = async (source: ImagePixels, width: number, height: number) => {
        asked.push([width, height]);
        const { data, info } = await sharp(Buffer.from(source.data.buffer, source.data.byteOffset, source.data.byteLength), { raw: { width: source.width, height: source.height, channels: 4 } }).resize(width, height, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
        return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
      };
      const plain = await composeContactSheet([big, small], options);
      const shrunk = await composeContactSheet([big, small], { ...options, shrink });
      // The big image (1200 -> 100 wide) is shrunk to its cell; the small one (30 -> 100 wide) is drawn as it is.
      expect(asked).toEqual([[100, 67]]);
      expect(shrunk.layout).toEqual(plain.layout);
      const [a, b] = await Promise.all([plain.bytes, shrunk.bytes].map((bytes) => sharp(bytes).ensureAlpha().raw().toBuffer()));
      let sum = 0;
      for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
      expect(sum / a.length).toBeLessThan(2);
    } finally {
      canvas.dispose();
    }
  });

  it('sizes the label strip for several lines and writes JPEG on ask', async (context) => {
    await needsCanvas(context);
    const canvas = await installHeadlessCanvas();
    try {
      const { bytes, layout } = await composeContactSheet([solid(10, 10, [9, 9, 9, 255])], { gap: 0, labels: ['a\nb\nc'], labelSize: 10, format: 'jpeg', quality: 70 });
      // Three lines: round(10 * 3.8) plus two extra pitches of round(10 * 0.2).
      expect(layout.labelHeight).toBe(38 + 2 * 2);
      expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
      await expect(composeContactSheet([null], {})).rejects.toThrow(/at least one image that exists/);
    } finally {
      canvas.dispose();
    }
  });
});

describe('cascade.image.Measure', () => {
  it('reads channel statistics, the histogram and the box of what is not background', () => {
    const image = box(10, 8, [2, 3, 6, 5]);
    const measured = measurePixels(image, { bins: 4, background: [0, 0, 0, 1] });
    expect(measured.size).toEqual([10, 8]);
    expect(measured.foreground).toMatchObject({ mode: 'background', count: 8, fraction: 0.1, bbox: [2, 3, 6, 5] });
    expect(measured.channels.luma).toMatchObject({ mean: 0.1, min: 0, max: 1 });
    expect(measured.channels.a).toMatchObject({ mean: 1, std: 0 });
    expect(measured.histogram!.luma).toEqual([72, 0, 0, 8]);
    expect(measurePixels(solid(4, 4, [255, 255, 255, 255]), { bins: 0 }).foreground).toMatchObject({ count: 0, bbox: [] });
  });

  it('uses alpha when the image has transparency, and reports alpha area', () => {
    const image = solid(4, 4, [10, 10, 10, 0]);
    for (const [x, y] of [[1, 1], [2, 1], [1, 2]]) image.data.set([10, 10, 10, 255], (y! * 4 + x!) * 4);
    const measured = measurePixels(image, {});
    expect(measured.foreground).toMatchObject({ mode: 'alpha', count: 3, bbox: [1, 1, 3, 3] });
    expect(measured.foreground.fraction).toBeCloseTo(0.1875, 6);
  });

  it('profiles rows over a band and finds edges along a row', () => {
    const image = box(10, 8, [2, 3, 6, 5]);
    const rows = measurePixels(image, { bins: 0, background: [0, 0, 0, 1], profile: 'rows', band: [0.2, 0.6] });
    expect(rows.profile).toMatchObject({ axis: 'rows', band: [2, 6] });
    // Band columns 2..5 are all white on rows 3 and 4.
    expect(rows.profile!.foreground).toEqual([0, 0, 0, 1, 1, 0, 0, 0]);
    const edges = measurePixels(image, { bins: 0, edgeAxis: 'row', edgeAt: 4 / 7 });
    expect(edges.edges).toEqual({ axis: 'row', at: 4, positions: [{ position: 2, step: 1 }, { position: 6, step: -1 }] });
    const column = measurePixels(image, { bins: 0, edgeAxis: 'column', edgeAt: 0.5 });
    expect(column.edges!.positions.map((edge) => edge.position)).toEqual([3, 5]);
  });
});

describe('cascade.image.Diff', () => {
  it('scores identical images as 0 and 100 dB, and a change by how big it is', () => {
    const a = box(16, 16, [4, 4, 12, 12]);
    expect(comparePixels(a, a)).toMatchObject({ mae: 0, mse: 0, psnr: 100, ssim: 1, changedFraction: 0 });
    const b = box(16, 16, [4, 4, 12, 8]);
    const report = comparePixels(a, b);
    expect(report.changedFraction).toBeCloseTo(32 / 256, 6);
    expect(report.mae).toBeCloseTo(0.09375, 5);
    expect(report.ssim).toBeLessThan(0.95);
    expect(report.psnr).toBeLessThan(20);
    expect(() => comparePixels(a, box(8, 8, [0, 0, 1, 1]))).toThrow(/resize one/);
  });

  it('draws a heatmap that is black where the images agree and white where they part', () => {
    const heat = heatmapPixels(solid(2, 1, [0, 0, 0, 255]), box(2, 1, [1, 0, 2, 1]));
    expect([...heat.data]).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  });

  it('lists the frames that changed from the one before', () => {
    const still = solid(8, 8, [20, 20, 20, 255]);
    const moved = solid(8, 8, [200, 20, 20, 255]);
    const { indices, steps } = changedFrames([still, still, moved, moved, still], 0.002);
    expect(indices).toEqual([2, 4]);
    expect(steps.map((step) => step.index)).toEqual([1, 2, 3, 4]);
  });
});

describe('review nodes in a graph', () => {
  it('runs ContactSheet over items (one missing), Measure and Diff headless', async (context) => {
    await needsCanvas(context);
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-review-')));
    roots.push(root);
    await sharp({ create: { width: 20, height: 10, channels: 3, background: '#ff0000' } }).png().toFile(path.join(root, 'a.png'));
    await sharp({ create: { width: 20, height: 10, channels: 3, background: '#ff0000' } }).png().toFile(path.join(root, 'same.png'));
    await sharp({ create: { width: 20, height: 10, channels: 3, background: '#0000ff' } }).png().toFile(path.join(root, 'b.png'));
    const file = path.join(root, 'review.cascade');
    const wire = (from: string, port: string, to: string, input: string) => [[from, 0, port], [to, 0, input]];
    const document = {
      version: '0.2',
      nodes: [
        { id: 'a', module: 'cascade.image.Image', props: { file: 'a.png' } },
        { id: 'b', module: 'cascade.image.Image', props: { file: 'b.png' } },
        {
          id: 'sheet', module: 'cascade.image.ContactSheet',
          props: { items: 'one|a.png\ngone|missing.png\ntwo|b.png', columns: 3, gap: 0, margin: 0, cellWidth: 20, fit: 'cover', aspect: 2 },
        },
        { id: 'diff', module: 'cascade.image.Diff', props: { metric: 'mae' } },
        { id: 'measure', module: 'cascade.image.Measure', props: { background: [1, 0, 0, 1] } },
      ],
      connections: [wire('a', 'image', 'diff', 'a'), wire('b', 'image', 'diff', 'b'), wire('b', 'image', 'measure', 'image')],
    };
    fs.writeFileSync(file, JSON.stringify(document));
    const sheet = (await cookNode(file, document, 'sheet')).outputs;
    expect((sheet.get('info') as { count: number; size: number[] })).toMatchObject({ count: 3, size: [60, 35] });
    const diff = (await cookNode(file, document, 'diff')).outputs;
    expect(diff.get('score') as number).toBeGreaterThan(0.3);
    expect((diff.get('report') as { size: number[] }).size).toEqual([20, 10]);
    expect((diff.get('heatmap') as { path: string }).path).toBeTruthy();
    const measure = (await cookNode(file, document, 'measure')).outputs;
    expect(measure.get('area')).toBe(1);
    expect(measure.get('bbox')).toEqual([0, 0, 20, 10]);
  }, 60_000);
});
