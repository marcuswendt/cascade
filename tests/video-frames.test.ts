/**
 * cascade.video.Frames (lane D2, 27 Nov): frames of a clip as paths and labels,
 * wired into the portable cascade.image.ContactSheet. Skips without ffmpeg.
 */
import { afterEach, describe, expect, it, type TestContext } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

withVideo('cascade.video.Frames into ContactSheet', () => {
  function project() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-frames-')));
    roots.push(root);
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'frames', libraries: ['video'], commands: { ffmpeg, ffprobe } }));
    // Red for the first second, blue for the second: a frame's colour says where it came from.
    execFileSync(ffmpeg!, [
      '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=10:d=1',
      '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:r=10:d=1', '-filter_complex', '[0][1]concat=n=2:v=1:a=0',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(root, 'two.mp4'),
    ]);
    return { root, file: path.join(root, 'index.cascade') };
  }
  const frames = (props: Record<string, unknown>) => ({ id: 'frames', module: 'cascade.video.Frames', props: { file: 'two.mp4', ...props } });

  it('lists frames at times, fractions and evenly spaced counts, with time labels', async () => {
    const { file } = project();
    const run = async (props: Record<string, unknown>) => {
      const document = { version: '0.2', nodes: [frames(props)], connections: [] };
      fs.writeFileSync(file, JSON.stringify(document));
      return (await cookNode(file, document, 'frames')).outputs;
    };
    const byTime = await run({ times: '0.2, 1.5, 99' });
    expect((byTime.get('labels') as string).split('\n').slice(0, 2)).toEqual(['0.2s', '1.5s']);
    expect((byTime.get('list') as { path: string; label: string }[]).map((entry) => entry.label).slice(0, 2)).toEqual(['0.2s', '1.5s']);
    expect((byTime.get('list') as { path: string }[])[0]!.path).toMatch(/\.png$/);
    expect((byTime.get('info') as { frames: { seconds: number }[] }).frames.map((frame) => frame.seconds)).toEqual([0.2, 1.5, 1.95]);
    const byFraction = await run({ fractions: '0.25, 50%, 0.75' });
    expect(byFraction.get('labels')).toBe('0.5s\n1s\n1.5s');
    const spread = await run({ count: 4 });
    expect((spread.get('info') as { frames: { seconds: number }[] }).frames.map((frame) => frame.seconds)).toEqual([0.25, 0.75, 1.25, 1.75]);
    expect((await run({})).get('list')).toHaveLength(1);
  }, 60_000);

  it('feeds ContactSheet: one labelled cell per frame, in order', async (context: TestContext) => {
    if (!(await canvasAvailable())) context.skip();
    const { file } = project();
    const document = {
      version: '0.2',
      nodes: [frames({ count: 2 }), { id: 'sheet', module: 'cascade.image.ContactSheet', props: { columns: 2, gap: 0, margin: 0, cellWidth: 64 } }],
      connections: [[['frames', 0, 'list'], ['sheet', 0, 'list']]],
    };
    fs.writeFileSync(file, JSON.stringify(document));
    const info = (await cookNode(file, document, 'sheet')).outputs.get('info') as { count: number; size: number[] };
    expect(info.count).toBe(2);
    expect(info.size[0]).toBe(128);
    expect(info.size[1]).toBeGreaterThan(48); // the label strip under each cell
  }, 60_000);

  it('does nothing without a clip', async () => {
    const { file } = project();
    const document = { version: '0.2', nodes: [{ id: 'frames', module: 'cascade.video.Frames', props: {} }], connections: [] };
    fs.writeFileSync(file, JSON.stringify(document));
    expect((await cookNode(file, document, 'frames')).outputs.get('list')).toBeUndefined();
  }, 60_000);
});

withVideo('cascade.video.Source with extractFrames', () => {
  /** Ten frames; in Matroska there is no stored count, and the longer sound makes duration x fps say 20. */
  function project(name: string) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-extract-')));
    roots.push(root);
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'extract', libraries: ['video'], writes: ['out'], commands: { ffmpeg, ffprobe } }));
    execFileSync(ffmpeg!, [
      '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=duration=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', path.join(root, name),
    ]);
    const document = {
      version: '0.2',
      nodes: [
        { id: 's', module: 'cascade.video.Source', props: { file: name, extractFrames: true } },
        { id: 'e', module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/film.mp4', fps: 10 } },
      ],
      connections: [[['s', 2, 'frames'], ['e', 1, 'frames']]],
    };
    const file = path.join(root, 'index.cascade');
    fs.writeFileSync(file, JSON.stringify(document));
    return { root, file, document };
  }

  for (const [name, counted] of [['long.mkv', 20], ['exact.mp4', 10]] as const) {
    it(`lists only the frames ffmpeg wrote, first run and cached, and they encode (${name})`, async () => {
      const { root, file, document } = project(name);
      for (let pass = 0; pass < 2; pass++) {
        const { outputs } = await cookNode(file, document, 's');
        expect((outputs.get('info') as { frames: number }).frames).toBe(counted);
        const list = outputs.get('frames') as string[];
        expect(list.map((entry) => path.basename(entry))).toEqual(Array.from({ length: 10 }, (_, index) => `f0000${index}.png`));
        expect(list.every((entry) => fs.existsSync(path.join(root, entry)))).toBe(true);
      }
      await cookNode(file, document, 'e');
      expect(fs.statSync(path.join(root, 'out/film.mp4')).size).toBeGreaterThan(0);
    }, 60_000);
  }
});
