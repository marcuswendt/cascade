/**
 * `cascade sweep` (lane A, 27 Nov): argument parsing, the cartesian product,
 * cell labels, preview-size overrides, and one real run on a tiny project.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { canvasAvailable } from '@/cli/headlessCanvas';
import { parseSweepArgs, parseSweepValues, previewOverrides, runSweep, sweepLabel, sweepSteps } from '@/cli/sweep';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('parseSweepArgs', () => {
  it('reads a graph, axes and options', () => {
    const options = parseSweepArgs(['g.cascade', 'close.yaw=0,45,90', 'close.pitch=0,12', '--node', 'out', '--frame', '3', '--final', '--max', '100']);
    expect(options.graph).toBe('g.cascade');
    expect(options.axes).toEqual([
      { node: 'close', prop: 'yaw', values: [0, 45, 90] },
      { node: 'close', prop: 'pitch', values: [0, 12] },
    ]);
    expect(options).toMatchObject({ node: 'out', frame: 3, final: true, max: 100 });
  });

  it('reads words and JSON values', () => {
    expect(parseSweepValues('add,screen')).toEqual(['add', 'screen']);
    expect(parseSweepValues('[1,2],[3,4]')).toEqual([[1, 2], [3, 4]]);
  });

  it('names the fix in the error', () => {
    expect(() => parseSweepArgs(['g.cascade'])).toThrow(/at least one <node>.<prop>/);
    expect(() => parseSweepArgs(['g.cascade', 'yaw=1,2'])).toThrow(/not <node>.<prop>=/);
    expect(() => parseSweepArgs(['g.cascade', 'a.b=1', 'a.b=2'])).toThrow(/listed twice/);
    expect(() => parseSweepArgs(['g.cascade', 'a.b=1', '--bogus'])).toThrow(/Unknown option --bogus/);
    expect(() => parseSweepArgs(['g.cascade', 'a.b=1', '--frame'])).toThrow(/needs a value/);
  });
});

describe('sweepSteps and sweepLabel', () => {
  const axes = [
    { node: 'close', prop: 'yaw', values: [0, 45] },
    { node: 'close', prop: 'sheets', values: [48] },
    { node: 'close', prop: 'pitch', values: [0, 12] },
  ];

  it('is the cartesian product, first axis slowest, fixed axes in every cell', () => {
    const steps = sweepSteps(axes);
    expect(steps).toHaveLength(4);
    expect(steps.map((step) => [step.set['close.yaw'], step.set['close.pitch']])).toEqual([[0, 0], [0, 12], [45, 0], [45, 12]]);
    expect(steps.every((step) => step.set['close.sheets'] === 48)).toBe(true);
    expect(Object.keys(steps[1]!.varied)).toEqual(['close.yaw', 'close.pitch']);
  });

  it('labels with the values, dropping the node id when it is shared', () => {
    expect(sweepLabel(1, { 'close.yaw': 0, 'close.pitch': 12 })).toBe('#2\nyaw 0\npitch 12');
    expect(sweepLabel(0, { 'a.mode': 'add', 'b.mode': 'screen' })).toBe('#1\na.mode add\nb.mode screen');
  });
});

describe('previewOverrides', () => {
  it('scales size to the long edge, keeping the ratio', () => {
    expect(previewOverrides({ props: { size: [2000, 1000] } }, {}, 500, new Set(), 'out')).toEqual({ 'out.size': [500, 250] });
  });

  it('scales width and height, and reads a { value } prop', () => {
    expect(previewOverrides({ props: { width: { value: 1080 }, height: 1350 } }, {}, 540, new Set(), 'out')).toEqual({ 'out.width': 432, 'out.height': 540 });
  });

  it('leaves a size that is already small, a swept size, and a missing size alone', () => {
    expect(previewOverrides({ props: { size: [100, 50] } }, {}, 500, new Set(), 'out')).toEqual({});
    expect(previewOverrides({ props: { size: [2000, 1000] } }, {}, 500, new Set(['out.size']), 'out')).toEqual({});
    expect(previewOverrides({}, {}, 500, new Set(), 'out')).toEqual({});
  });

  it('falls back to the node defaults', () => {
    expect(previewOverrides({}, { size: [1000, 1000] }, 250, new Set(), 'out')).toEqual({ 'out.size': [250, 250] });
  });
});

describe('runSweep', () => {
  it('sweeps a file prop on a tiny project without editing the graph', async (context) => {
    if (!(await canvasAvailable())) context.skip();
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sweep-')));
    roots.push(root);
    await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ff0000' } }).png().toFile(path.join(root, 'a.png'));
    await sharp({ create: { width: 40, height: 20, channels: 3, background: '#0000ff' } }).png().toFile(path.join(root, 'b.png'));
    const file = path.join(root, 'tiny.cascade');
    const text = JSON.stringify({ version: '0.2', nodes: [{ id: 'pic', module: 'cascade.image.Image', props: { file: 'a.png' } }], connections: [] });
    fs.writeFileSync(file, text);

    const result = await runSweep(parseSweepArgs([file, 'pic.file=a.png,b.png', '--out', path.join(root, 'out'), '--cell', '40']));
    expect(result.status).toBe('completed');
    expect(result.count).toBe(2);
    expect(result.cells.map((cell) => cell.error)).toEqual([undefined, undefined]);
    expect(result.cells.every((cell) => cell.image && fs.existsSync(cell.image))).toBe(true);
    expect(result.cells[0]!.label).toContain('file a.png');
    expect(fs.existsSync(result.sheet!.file)).toBe(true);
    expect(fs.existsSync(result.manifest)).toBe(true);
    expect(result.timings.startupMs).toBeGreaterThan(0);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  }, 60_000);
});
