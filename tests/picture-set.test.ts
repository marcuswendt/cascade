/**
 * The default set of scripts/compare-pictures.mjs: every graph cooks and gives
 * a picture, and the script tells a changed or missing picture from a match.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp, { type Sharp } from 'sharp';
import { compareFolders, copyProject, loadGraphs, parseArgs } from '../scripts/compare-pictures.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-picture-set-'));
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

const graphs = loadGraphs(undefined);

describe('the default picture set', () => {
  it('has its five graphs', () => {
    expect(graphs.map((graph) => graph.label)).toEqual(['film-grain', 'loop-solid', 'solid-3d', 'switch-subnet-keys', 'text-glow']);
  });

  it.concurrent.each(graphs)('$label cooks a picture', async (graph) => {
    const file = copyProject(graph, path.join(temp, graph.label));
    const out = path.join(temp, graph.label, 'pictures');
    // The CLI from source: verify does not build dist/.
    await promisify(execFile)(process.execPath, ['--import', 'tsx', path.resolve('src/cli/index.ts'), 'run', file, '--out', out, '--no-cache']);
    const pictures = fs.readdirSync(out).filter((name) => name.endsWith('.png'));
    expect(pictures.length).toBeGreaterThan(0);
    for (const name of pictures) {
      const { channels } = await sharp(path.join(out, name)).stats();
      expect(Math.max(...channels.slice(0, 3).map((channel) => channel.stdev))).toBeGreaterThan(1);
    }
  }, 60_000);
});

describe('compare-pictures', () => {
  const folder = async (name: string, files: Record<string, Sharp>) => {
    const target = path.join(temp, name);
    fs.mkdirSync(target, { recursive: true });
    for (const [file, image] of Object.entries(files)) await image.png().toFile(path.join(target, file));
    return target;
  };
  const flat = (values: number[], width = 2) => sharp(Uint8Array.from(values), { raw: { width, height: values.length / 3 / width, channels: 3 } });
  const deep = (values: number[]) => sharp(Uint16Array.from(values), { raw: { width: 2, height: 1, channels: 3 } }).toColourspace('rgb16');

  it('names each changed, resized, missing and added picture and leaves its pair', async () => {
    const same = [1, 2, 3, 4, 5, 6];
    const before = await folder('before', { 'a.png': flat(same), 'b.png': flat(same), 'c.png': flat(same), 'gone.png': flat(same), 'deep.png': deep([256, 0, 0, 0, 0, 0]) });
    const after = await folder('after', { 'a.png': flat(same), 'b.png': flat([1, 2, 3, 4, 9, 6]), 'c.png': flat(same, 1), 'new.png': flat(same), 'deep.png': deep([257, 0, 0, 0, 0, 0]) });
    const report = await folder('report', {});
    const result = await compareFolders('g', { before, after }, report);
    expect(result.pictures).toBe(6);
    expect(result.changes).toMatchObject([
      { picture: 'b.png', change: 'pixels', pixels: 1, of: 2, maxDelta: 4 },
      { picture: 'c.png', change: 'size', before: '2x1', after: '1x2' },
      { picture: 'deep.png', change: 'pixels', pixels: 1, maxDelta: 1 },
      { picture: 'gone.png', change: 'missing' },
      { picture: 'new.png', change: 'added' },
    ]);
    expect(fs.readdirSync(report)).toEqual(expect.arrayContaining(['g__b.png.before.png', 'g__b.png.after.png', 'g__gone.png.before.png', 'g__new.png.after.png']));
  });

  it('refuses unknown flags and a list inside the repository', () => {
    expect(() => parseArgs(['--fast'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--list'])).toThrow(/needs a value/);
    expect(() => loadGraphs(path.resolve('package.json'))).toThrow(/outside the repository/);
  });
});
