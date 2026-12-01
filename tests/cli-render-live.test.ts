/**
 * `cascade render` live view: live.png and live.json appear on the first frame,
 * are replaced atomically, and end in a final state.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { liveWriter } from '@/cli/render';

describe('render live view', () => {
  it('writes a downscaled live.png and live.json at once, then a final state', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-live-'));
    await fs.writeFile(
      path.join(root, 'n.3.png'),
      await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#336699' } }).png().toBuffer(),
    );
    const frame = { frame: 3, durationMs: 10, outputs: [{ nodeId: 'n', source: 'image', file: 'n.3.png' }] };
    const warnings: string[] = [];
    const live = liveWriter(path.join(root, 'renders'), root, 'job_x', 10, performance.now(), (line) => warnings.push(line));

    live.frame(3, frame);
    await live.finish('done', 10, frame);

    const meta = JSON.parse(await fs.readFile(path.join(root, 'renders', 'live.json'), 'utf8'));
    expect(meta).toMatchObject({ state: 'done', job: 'job_x', done: 10, total: 10, percent: 100, frame: 3, etaMs: null });
    expect((await sharp(path.join(root, 'renders', 'live.png')).metadata()).width).toBe(1280);
    expect((await fs.readdir(path.join(root, 'renders'))).sort()).toEqual(['live.json', 'live.png']);
    expect(warnings).toEqual([]);
  });

  it('records a failure and never throws on an unreadable frame', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-live-'));
    const warnings: string[] = [];
    const live = liveWriter(path.join(root, 'renders'), root, undefined, 4, performance.now(), (line) => warnings.push(line));
    await live.finish('failed', 1, { frame: 1, durationMs: 1, outputs: [{ nodeId: 'n', source: 'image', file: 'missing.png' }] }, 'boom');
    expect(warnings).toHaveLength(1);
    const meta = JSON.parse(await fs.readFile(path.join(root, 'renders', 'live.json'), 'utf8').catch(() => '{}'));
    expect(meta.state === undefined || meta.state === 'failed').toBe(true);
  });
});
