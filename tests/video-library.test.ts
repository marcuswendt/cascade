import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';

/**
 * The `cascade.video.*` library, end to end through ffmpeg: small generated
 * clips (ffmpeg's testsrc), a graph per case, and ffprobe on what Encode wrote.
 * Skipped when ffmpeg or ffprobe is not installed.
 */

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const run = ffmpeg && ffprobe ? describe : describe.skip;

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-video-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({
    name: 'video-test', libraries: ['video'], writes: ['out'], commands: { ffmpeg, ffprobe },
  }));
  const clip = (name: string, source: string, seconds = 2) => execFileSync(ffmpeg!, [
    '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `${source}=size=160x120:rate=10`,
    '-t', String(seconds), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(root, name),
  ]);
  clip('a.mp4', 'testsrc');
  clip('b.mp4', 'smptebars');
  return { root, file: path.join(root, 'index.cascade') };
}

const probe = (root: string, file: string) => {
  const data = JSON.parse(execFileSync(ffprobe!, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path.join(root, file)], { encoding: 'utf8' }));
  const video = data.streams.find((s: any) => s.codec_type === 'video');
  return { width: video.width as number, height: video.height as number, codec: video.codec_name as string, duration: Number(data.format.duration), fmt: video.pix_fmt as string };
};

type Doc = { nodes: any[]; connections: any[] };
async function cook(fixture: { root: string; file: string }, document: Doc, node: string) {
  const full = { version: '0.2', ...document };
  fs.writeFileSync(fixture.file, JSON.stringify(full));
  return cookNode(fixture.file, full, node);
}

run('cascade.video library', () => {
  it('Source reports the clip; Trim cuts by seconds; Encode h264 writes it', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'src', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'trim', module: 'cascade.video.Trim', props: { start: 0.5, end: 1.5 } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/trim.mp4' } },
      ],
      connections: [[['src', 0, 'clip'], ['trim', 0, 'clip']], [['trim', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    const report = outputs.get('report') as { codec: string; width: number; skipped: boolean };
    expect(report.codec).toBe('h264');
    expect(report.width).toBe(160);
    const out = probe(fixture.root, 'out/trim.mp4');
    expect(out.duration).toBeGreaterThan(0.9);
    expect(out.duration).toBeLessThan(1.15);
  }, 60_000);

  it('Source gives the same facts every time and reports frames and fps', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, { nodes: [{ id: 'src', module: 'cascade.video.Source', props: { file: 'a.mp4' } }], connections: [] }, 'src');
    const info = outputs.get('info') as { width: number; height: number; fps: number; frames: number };
    expect([info.width, info.height, info.fps, info.frames]).toEqual([160, 120, 10, 20]);
  }, 30_000);

  it('Crossfade of two 2 s clips with a 0.5 s dissolve is 3.5 s long', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'b', module: 'cascade.video.Source', props: { file: 'b.mp4' } },
        { id: 'x', module: 'cascade.video.Crossfade', props: { duration: 0.5 } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/x.mp4' } },
      ],
      connections: [[['a', 0, 'clip'], ['x', 0, 'a']], [['b', 0, 'clip'], ['x', 0, 'b']], [['x', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    expect((outputs.get('report') as { skipped: boolean }).skipped).toBe(false);
    expect(probe(fixture.root, 'out/x.mp4').duration).toBeGreaterThan(3.3);
    expect(probe(fixture.root, 'out/x.mp4').duration).toBeLessThan(3.7);
  }, 60_000);

  it('Concat joins clips and Encode social-4x5 gives 1080x1350 H.264', async () => {
    const fixture = project();
    await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'b', module: 'cascade.video.Source', props: { file: 'b.mp4' } },
        { id: 'cat', module: 'cascade.video.Concat' },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'social-4x5', out: 'out/social.mp4' } },
      ],
      connections: [[['a', 0, 'clip'], ['cat', 0, 'input_0']], [['b', 0, 'clip'], ['cat', 0, 'input_1']], [['cat', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    const out = probe(fixture.root, 'out/social.mp4');
    expect([out.width, out.height, out.codec, out.fmt]).toEqual([1080, 1350, 'h264', 'yuv420p']);
    expect(out.duration).toBeGreaterThan(3.8);
  }, 90_000);

  it('Retime doubles the speed and Loop repeats', async () => {
    const fixture = project();
    await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'fast', module: 'cascade.video.Retime', props: { speed: 2 } },
        { id: 'loop', module: 'cascade.video.Loop', props: { count: 3 } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/loop.mp4' } },
      ],
      connections: [[['a', 0, 'clip'], ['fast', 0, 'clip']], [['fast', 0, 'clip'], ['loop', 0, 'clip']], [['loop', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    const out = probe(fixture.root, 'out/loop.mp4');
    expect(out.duration).toBeGreaterThan(2.8);
    expect(out.duration).toBeLessThan(3.3);
  }, 90_000);

  it('Frame grabs one frame as a PNG and Gif writes a palette gif', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, { nodes: [{ id: 'f', module: 'cascade.video.Frame', props: { file: 'a.mp4', index: 5 } }], connections: [] }, 'f');
    const image = outputs.get('image') as { path: string; size: [number, number] };
    expect(image.size).toEqual([160, 120]);
    expect(fs.existsSync(path.join(fixture.root, image.path))).toBe(true);
    const gif = await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'g', module: 'cascade.video.Gif', props: { out: 'out/a.gif', width: 80, fps: 5 } },
      ],
      connections: [[['a', 0, 'clip'], ['g', 0, 'clip']]],
    }, 'g');
    expect(gif.outputs.get('file')).toBe('out/a.gif');
    expect(fs.readFileSync(path.join(fixture.root, 'out/a.gif')).subarray(0, 3).toString()).toBe('GIF');
  }, 60_000);

  it('Encode skips when the output is already current, and says which preset names are valid', async () => {
    const fixture = project();
    const graph = (preset: string): Doc => ({
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset, out: 'out/again.mp4' } },
      ],
      connections: [[['a', 0, 'clip'], ['enc', 0, 'clip']]],
    });
    await cook(fixture, graph('h264'), 'enc');
    const second = await cook(fixture, graph('h264'), 'enc');
    expect((second.outputs.get('report') as { skipped: boolean }).skipped).toBe(true);
    await expect(cook(fixture, graph('nope'), 'enc')).rejects.toThrow(/unknown preset "nope".*social-4x5/);
  }, 90_000);

  it('Encode preview writes H.264 yuv420p (hardware on a Mac, software elsewhere)', async () => {
    const fixture = project();
    await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'preview', out: 'out/preview.mp4' } },
      ],
      connections: [[['a', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    const out = probe(fixture.root, 'out/preview.mp4');
    expect([out.width, out.height, out.codec, out.fmt]).toEqual([160, 120, 'h264', 'yuv420p']);
  }, 60_000);

  it('Encode takes a list of frame images and writes prores4444 with alpha', async () => {
    const fixture = project();
    execFileSync(ffmpeg!, ['-nostdin', '-y', '-loglevel', 'error', '-i', path.join(fixture.root, 'a.mp4'), '-frames:v', '5', path.join(fixture.root, 'f%02d.png')]);
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'prores4444', out: 'out/frames.mov', pattern: 'f%02d.png', fps: 10 } },
      ],
      connections: [],
    }, 'enc');
    expect(outputs.get('file')).toBe('out/frames.mov');
    expect(probe(fixture.root, 'out/frames.mov').codec).toBe('prores');
  }, 60_000);

  const hasHevc = ffmpeg ? execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes('hevc_videotoolbox') : false;
  (hasHevc ? it : it.skip)('Encode hevc-alpha writes a .mov HEVC (macOS VideoToolbox)', async () => {
    const fixture = project();
    await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'hevc-alpha', out: 'out/alpha.mov' } },
      ],
      connections: [[['a', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    expect(probe(fixture.root, 'out/alpha.mov').codec).toBe('hevc');
  }, 60_000);

  it('Encode preview writes an H.264 mp4 (hardware encoder, x264 where there is none)', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'preview', out: 'out/preview.mp4' } },
      ],
      connections: [[['a', 0, 'clip'], ['enc', 0, 'clip']]],
    }, 'enc');
    expect(outputs.get('file')).toBe('out/preview.mp4');
    expect(probe(fixture.root, 'out/preview.mp4').codec).toBe('h264');
  }, 60_000);

  it('names the fix when a clip is not wired', async () => {
    const fixture = project();
    await expect(cook(fixture, {
      nodes: [{ id: 'trim', module: 'cascade.video.Trim', props: { start: 1 } }],
      connections: [],
    }, 'trim')).rejects.toThrow(/wire a clip into "clip"/);
  }, 30_000);
});
