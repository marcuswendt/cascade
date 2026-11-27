/**
 * Engine gaps closed for retiring the commons still-pipeline and sheet nodes
 * (lane D2, 27 Nov): ContactSheet video items and `out`, alias `ports`, and
 * Crop `units` and `rotate`. Video cases skip when ffmpeg is not installed.
 */
import { afterEach, describe, expect, it, type TestContext } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { aliasTable, applyAliases } from '../packages/runtime/src/aliases';
import { parseVideoItem } from '../packages/runtime/src/builtins/image/contactSheet.js';
import { cropPlanar } from '../packages/runtime/src/builtins/image/ops.js';
import { Planar } from '../packages/runtime/src/builtins/image/planar.js';
import { validateNodeDefinition } from '../packages/contracts/src/index';
import { canvasAvailable } from '@/cli/headlessCanvas';
import { cookNode } from '@/cli/locks/cook';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const withVideo = ffmpeg && ffprobe ? describe : describe.skip;

describe('alias ports', () => {
  const table = aliasTable([], { 'project.old': { module: 'cascade.image.New', ports: { pic: 'image', pics: 'images' } } });
  const nodes = [{ id: 'o', module: 'project.old' }, { id: 'k', module: 'cascade.image.Keep' }];

  it('rewires tuple and object connections on the aliased node only, and leaves ports it does not name', () => {
    const tuple = applyAliases({ nodes, connections: [[['k', 0, 'image'], ['o', 0, 'pics']], [['o', 0, 'pic'], ['k', 0, 'image']], [['o', 0, 'other'], ['k', 0, 'image']]] }, table);
    expect(tuple.document.connections).toEqual([[['k', 0, 'image'], ['o', 0, 'images']], [['o', 0, 'image'], ['k', 0, 'image']], [['o', 0, 'other'], ['k', 0, 'image']]]);
    const object = applyAliases({ nodes, connections: [{ source: { nodeId: 'o', outputName: 'pic' }, target: { nodeId: 'k', inputName: 'pic' } }] }, table);
    expect(object.document.connections[0]).toEqual({ source: { nodeId: 'o', outputName: 'image' }, target: { nodeId: 'k', inputName: 'pic' } });
  });

  it('composes ports along a chain and validates the field in a definition', () => {
    const chain = aliasTable([], { a: { module: 'b', ports: { x: 'y' } }, b: { module: 'c', ports: { y: 'z' } } });
    const { document } = applyAliases({ nodes: [{ id: 'n', module: 'a' }, { id: 'm', module: 'c' }], connections: [[['n', 0, 'x'], ['m', 0, 'in']]] }, chain);
    expect(document.connections[0][0]).toEqual(['n', 0, 'z']);
    const bad = validateNodeDefinition({ apiVersion: 1, runsOn: 'server', label: 'X', description: 'x', category: 'adjust', tags: ['x'], replaces: [{ module: 'old', ports: { a: '' } }], props: {} } as never);
    expect(JSON.stringify(bad)).toContain('ports must map');
  });
});

describe('Crop units and rotate', () => {
  function ramp(width: number, height: number): Planar {
    const image = Planar.rgba(width, height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = y * width + x;
      image.channels[0]![at] = x / (width - 1);
      image.channels[1]![at] = y / (height - 1);
      image.channels[2]![at] = 0.5;
      image.channels[3]![at] = 1;
    }
    return image;
  }
  const base = { mode: 'rect', rect: [0, 0, 1, 1], size: [1, 1], focus: [0.5, 0.5] };

  it('reads rect as fractions of the size, the same cut as pixels', () => {
    const image = ramp(40, 20);
    const byFraction = cropPlanar(image, { ...base, units: 'fraction', rect: [0.25, 0.5, 0.5, 0.5] });
    const byPixels = cropPlanar(image, { ...base, rect: [10, 10, 20, 10] });
    expect([byFraction.width, byFraction.height]).toEqual([20, 10]);
    expect([...byFraction.channels[0]!]).toEqual([...byPixels.channels[0]!]);
  });

  it('straightens about the centre, mirrors the corners it exposes, and matches the golden', async () => {
    const image = ramp(32, 32);
    const same = cropPlanar(image, { ...base, rect: [0, 0, 32, 32], rotate: 0 });
    expect([...same.channels[0]!]).toEqual([...image.channels[0]!]);
    const turned = cropPlanar(image, { ...base, rect: [0, 0, 32, 32], rotate: 10 });
    const { data, info } = await sharp(Buffer.from(turned.toPixels().data), { raw: { width: 32, height: 32, channels: 4 } }).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([32, 32]);
    const golden = path.join(import.meta.dirname, 'fixtures/image-golden/crop-rotate-10.png');
    if (!fs.existsSync(golden)) await sharp(data, { raw: { width: 32, height: 32, channels: 4 } }).png().toFile(golden);
    const expected = await sharp(golden).ensureAlpha().raw().toBuffer();
    expect(Buffer.from(data).equals(expected)).toBe(true);
    // The centre does not move; the middle of the left edge changes with the turn.
    const centre = (32 * 16 + 16) * 4;
    expect(Math.abs(data[centre]! - 0.5 * 255)).toBeLessThan(10);
    expect(data[(32 * 16) * 4]).not.toBe(0);
  });
});

withVideo('ContactSheet video items and out', () => {
  function project() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sheet-video-')));
    roots.push(root);
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'sheet-video', libraries: ['video'], writes: ['out'], commands: { ffmpeg, ffprobe } }));
    const clip = (name: string, colour: string) => execFileSync(ffmpeg!, [
      '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=64x48:r=10`,
      '-t', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(root, name),
    ]);
    clip('red.mp4', 'red');
    clip('blue.mp4', 'blue');
    return { root, file: path.join(root, 'index.cascade') };
  }
  async function sheet(props: Record<string, unknown>, context: TestContext) {
    if (!(await canvasAvailable())) context.skip();
    const { root, file } = project();
    const document = { version: '0.2', nodes: [{ id: 'sheet', module: 'cascade.image.ContactSheet', props }], connections: [] };
    fs.writeFileSync(file, JSON.stringify(document));
    return { root, outputs: (await cookNode(file, document, 'sheet')).outputs };
  }

  it('parses seconds, fractions, percentages and plain clips', () => {
    expect(parseVideoItem('a/b.mp4@12.5')).toEqual({ path: 'a/b.mp4', at: { seconds: 12.5 } });
    expect(parseVideoItem('b.mov@0.25')).toEqual({ path: 'b.mov', at: { fraction: 0.25 } });
    expect(parseVideoItem('b.mov@0.5s')).toEqual({ path: 'b.mov', at: { seconds: 0.5 } });
    expect(parseVideoItem('b.webm@50%')).toEqual({ path: 'b.webm', at: { fraction: 0.5 } });
    expect(parseVideoItem('b.mp4@1')).toEqual({ path: 'b.mp4', at: { seconds: 1 } });
    expect(parseVideoItem('b.mp4')).toEqual({ path: 'b.mp4' });
    expect(parseVideoItem('b.png@3')).toBeNull();
  });

  it('draws one frame per @ item and N evenly spaced frames per plain clip, and writes `out`', async (context) => {
    const { root, outputs } = await sheet({
      items: 'red|red.mp4@0.5s\nblue|blue.mp4@50%\nspread|red.mp4\ngone|missing.mp4@1',
      frames: 3, columns: 3, gap: 0, margin: 0, cellWidth: 64, out: 'out/video-sheet.png',
    }, context);
    const info = outputs.get('info') as { count: number; file: string; sources: { path: string; seconds: number }[]; size: number[] };
    // red@0.5s, blue@50%, then red.mp4 at 3 frames, then the missing clip as one blank cell.
    expect(info.count).toBe(6);
    expect(info.file).toBe('out/video-sheet.png');
    expect(info.sources.map((source) => source.seconds)).toEqual([0.5, 1, 0.333, 1, 1.667]);
    expect(info.size).toEqual([192, 96]);
    const { data, info: meta } = await sharp(path.join(root, 'out/video-sheet.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([meta.width, meta.height]).toEqual([192, 96]);
    const at = (x: number, y: number) => [...data.subarray((y * meta.width + x) * 4, (y * meta.width + x) * 4 + 3)];
    expect(at(32, 24)[0]).toBeGreaterThan(200);
    expect(at(96, 24)[2]).toBeGreaterThan(200);
    expect(at(160, 72)).toEqual([255, 255, 255]);
  }, 60_000);

  it('says the fix when ffmpeg is not allowed', async (context) => {
    if (!(await canvasAvailable())) context.skip();
    const { root, file } = project();
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'no-ffmpeg', writes: ['out'] }));
    const document = { version: '0.2', nodes: [{ id: 'sheet', module: 'cascade.image.ContactSheet', props: { items: 'red.mp4@0.5' } }], connections: [] };
    fs.writeFileSync(file, JSON.stringify(document));
    await expect(cookNode(file, document, 'sheet')).rejects.toThrow(/ffmpeg/);
  }, 60_000);
});
