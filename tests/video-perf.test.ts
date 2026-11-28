import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';

/**
 * Process-count guards for the video library: ffmpeg is wrapped by a script that
 * logs every start and end, so a test can assert how many processes a graph
 * spawns and how many ran at once. Counts, not milliseconds, so machine load
 * does not flake them. Skipped when ffmpeg or ffprobe is not installed.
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-video-perf-'));
  roots.push(root);
  const log = path.join(root, 'spawns.log');
  const wrapper = path.join(root, 'ffmpeg-wrapper.sh');
  fs.writeFileSync(wrapper, `#!/bin/sh\necho S >> "${log}"\n"${ffmpeg}" "$@"\ncode=$?\necho E >> "${log}"\nexit $code\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({
    name: 'video-perf', libraries: ['video'], writes: ['out'], commands: { ffmpeg: wrapper, ffprobe },
  }));
  const clip = (name: string, source: string) => execFileSync(ffmpeg!, [
    '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `${source}=size=160x120:rate=10`,
    '-t', '4', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(root, name),
  ]);
  clip('a.mp4', 'testsrc');
  clip('b.mp4', 'smptebars');
  const stats = () => {
    const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    let live = 0;
    let peak = 0;
    for (const line of lines) { live += line === 'S' ? 1 : -1; peak = Math.max(peak, live); }
    return { spawns: lines.filter((line) => line === 'S').length, peak };
  };
  const reset = () => fs.rmSync(log, { force: true });
  return { root, file: path.join(root, 'index.cascade'), stats, reset };
}

type Doc = { nodes: any[]; connections: any[] };
async function cook(fixture: { file: string }, document: Doc, node: string) {
  const full = { version: '0.2', ...document };
  fs.writeFileSync(fixture.file, JSON.stringify(full));
  return cookNode(fixture.file, full, node);
}

const frameHashes = (file: string): string[] => execFileSync(ffmpeg!, ['-nostdin', '-v', 'error', '-i', file, '-f', 'framemd5', '-'], { encoding: 'utf8' })
  .split('\n').filter((line) => line && !line.startsWith('#'));

/** Source a -> Trim -> Trim and Source b -> Trim into a Crossfade and an Encode. */
const chain = (out: string, extra: any[] = [], wires: any[] = []): Doc => ({
  nodes: [
    { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
    { id: 'b', module: 'cascade.video.Source', props: { file: 'b.mp4' } },
    { id: 't1', module: 'cascade.video.Trim', props: { start: 0, end: 3 } },
    { id: 't2', module: 'cascade.video.Trim', props: { start: 0.5, end: 2.5 } },
    { id: 't3', module: 'cascade.video.Trim', props: { start: 0, end: 2 } },
    { id: 'x', module: 'cascade.video.Crossfade', props: { duration: 0.5 } },
    { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'h264', out } },
    ...extra,
  ],
  connections: [
    [['a', 0, 'clip'], ['t1', 0, 'clip']], [['t1', 0, 'clip'], ['t2', 0, 'clip']], [['b', 0, 'clip'], ['t3', 0, 'clip']],
    [['t2', 0, 'clip'], ['x', 0, 'a']], [['t3', 0, 'clip'], ['x', 0, 'b']], [['x', 0, 'clip'], ['enc', 0, 'clip']],
    ...wires,
  ],
});

run('video fusion', () => {
  it('Source, Trim, Trim, Crossfade and Encode run one ffmpeg, and its frames equal one hand-written graph', async () => {
    const fixture = project();
    fixture.reset();
    await cook(fixture, chain('out/fused.mp4'), 'enc');
    expect(fixture.stats().spawns).toBe(1);
    const trim = (from: string, start: string, end: string, label: string) => `[${from}]trim=start=${start}:end=${end},setpts=PTS-STARTPTS`;
    const norm = 'scale=160:120:force_original_aspect_ratio=increase,crop=160:120,setsar=1,fps=10,format=yuv420p,settb=AVTB';
    const graph = `${trim('0:v', '0.000', '3.000', '')},trim=start=0.500:end=2.500,setpts=PTS-STARTPTS,${norm}[va];`
      + `${trim('1:v', '0.000', '2.000', '')},${norm}[vb];[va][vb]xfade=transition=fade:duration=0.500:offset=1.500[v];[v]pad=ceil(iw/2)*2:ceil(ih/2)*2[out]`;
    execFileSync(ffmpeg!, ['-nostdin', '-y', '-loglevel', 'error', '-i', path.join(fixture.root, 'a.mp4'), '-i', path.join(fixture.root, 'b.mp4'),
      '-filter_complex', graph, '-map', '[out]', '-r', '10', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart', '-an', '-t', '3.500', path.join(fixture.root, 'hand.mp4')]);
    const fused = frameHashes(path.join(fixture.root, 'out/fused.mp4'));
    expect(fused).toHaveLength(35);
    expect(fused).toEqual(frameHashes(path.join(fixture.root, 'hand.mp4')));
    fixture.reset();
    await cook(fixture, chain('out/fused.mp4'), 'enc');
    expect(fixture.stats().spawns).toBe(0);
  }, 90_000);

  it('a middle node renders only when something reads it, once, and a fused reader reuses that file', async () => {
    const fixture = project();
    fixture.reset();
    const middle = await cook(fixture, chain('out/fused.mp4'), 't2');
    expect(fixture.stats().spawns).toBe(0);
    const clip = middle.outputs.get('clip') as { path: string };
    expect(fs.existsSync(path.join(fixture.root, clip.path))).toBe(false);
    const readers = chain('out/fused.mp4', [{ id: 'g', module: 'cascade.video.Frame', props: { index: 3 } }], [[['t2', 0, 'clip'], ['g', 0, 'clip']]]);
    await cook(fixture, readers, 'g');
    expect(fixture.stats().spawns).toBe(2);
    expect(fs.existsSync(path.join(fixture.root, clip.path))).toBe(true);
    fixture.reset();
    await cook(fixture, readers, 'g');
    await cook(fixture, readers, 'enc');
    expect(fixture.stats().spawns).toBe(1);
  }, 90_000);
});

run('video process counts', () => {
  it('Frames: one seek per frame, four at a time, in request order', async () => {
    const fixture = project();
    const graph: Doc = { nodes: [{ id: 'f', module: 'cascade.video.Frames', props: { file: 'a.mp4', count: 12 } }], connections: [] };
    fixture.reset();
    const { outputs } = await cook(fixture, graph, 'f');
    const list = outputs.get('list') as { path: string; seconds: number }[];
    expect(list).toHaveLength(12);
    expect(list.map((entry) => entry.seconds)).toEqual([...list.map((entry) => entry.seconds)].sort((a, b) => a - b));
    for (const entry of list) expect(fs.existsSync(path.join(fixture.root, entry.path))).toBe(true);
    const { spawns, peak } = fixture.stats();
    expect(spawns).toBe(12);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  }, 60_000);
});
