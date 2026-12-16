/**
 * Single-frame live view: node events of one cook write live.json and a
 * live.png of the newest image a finished node handed over.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { liveStill } from '@/cli/liveStill';

function fakeGraph(images: Record<string, string>) {
  let listener: (event: any) => void = () => {};
  return {
    emit: (event: any) => listener(event),
    graph: {
      inspect: () => ({ nodes: [{ id: 'a' }, { id: 'b' }] }),
      subscribe: (fn: (event: any) => void) => { listener = fn; return () => {}; },
      getOutputs: (id: string) => new Map(images[id] ? [['image', images[id]]] : []),
    } as any,
  };
}

describe('single-frame live view', () => {
  it('writes the first node at once and a final done state', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-live-still-'));
    const png = path.join(root, 'a.png');
    await fs.writeFile(png, await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#336699' } }).png().toBuffer());
    const warnings: string[] = [];
    const live = liveStill(path.join(root, 'out'), (relative) => path.join(root, relative), 'job_x', (line) => warnings.push(line), true);
    const { graph, emit } = fakeGraph({ a: png });
    live.attach(graph);

    emit({ type: 'run:start', runId: 'r' });
    const real = performance.now.bind(performance);
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => real() + 4000);
    emit({ type: 'node:complete', runId: 'r', nodeId: 'a' });
    spy.mockRestore();
    await live.finish('done');

    const meta = JSON.parse(await fs.readFile(path.join(root, 'out', 'live.json'), 'utf8'));
    expect(meta).toMatchObject({ state: 'done', job: 'job_x', done: 1, total: 2, percent: 100, frame: null });
    expect((await sharp(path.join(root, 'out', 'live.png')).metadata()).width).toBe(1280);
    expect(warnings).toEqual([]);
  });

  it('leaves no files when the cook ends inside the first interval', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-live-still-'));
    const live = liveStill(path.join(root, 'out'), (relative) => path.join(root, relative), undefined, () => {}, true);
    const { graph, emit } = fakeGraph({});
    live.attach(graph);
    emit({ type: 'run:start', runId: 'r' });
    emit({ type: 'node:complete', runId: 'r', nodeId: 'a' });
    await live.finish('done');
    await expect(fs.readdir(path.join(root, 'out'))).rejects.toThrow();
  });

  // r11 lane E: `--out` is the user's folder; without a watcher (`--live`, CAIRN_JOB) a long cook adds nothing to it.
  it('leaves only the requested outputs in --out after a 4 s cook with no watcher', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-live-still-'));
    const out = path.join(root, 'out');
    await fs.mkdir(out);
    const png = path.join(out, 'a.png');
    await fs.writeFile(png, await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#336699' } }).png().toBuffer());
    const live = liveStill(out, (relative) => path.join(root, relative), undefined, () => {}, false);
    const { graph, emit } = fakeGraph({ a: png, b: png });
    live.attach(graph);
    emit({ type: 'run:start', runId: 'r' });
    const real = performance.now.bind(performance);
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => real() + 4000);
    emit({ type: 'node:complete', runId: 'r', nodeId: 'a' });
    emit({ type: 'node:complete', runId: 'r', nodeId: 'b' });
    spy.mockRestore();
    await live.finish('done');
    expect(await fs.readdir(out)).toEqual(['a.png']);
  });
});
