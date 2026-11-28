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
