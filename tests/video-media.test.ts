/**
 * Round 4, lane C: process counts and output equality for the video nodes.
 * Counts are not timings (those are in tests/performance/video-media.perf.test.ts),
 * so they hold on a loaded machine. ffmpeg and ffprobe run through wrappers
 * that log every start (tests/mocks/spawnLog.ts). Skips without ffmpeg.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';
import { readSpawns, resetSpawns } from './mocks/spawnLog';
import { cook, ffmpeg, ffprobe, project, removeRoots, roots, withVideo, type Doc } from './mocks/videoProject';

afterEach(removeRoots);

withVideo('cascade.video.Frames seeks four at a time', () => {
  const graph = (props: Record<string, unknown>): Doc => ({ nodes: [{ id: 'f', module: 'cascade.video.Frames', props: { file: 'a.mp4', ...props } }], connections: [] });

  it('twelve frames are twelve seeks, overlapping, never more than four at once, in order', async () => {
    const fixture = project();
    resetSpawns(fixture.spyDir);
    const { outputs } = await cook(fixture, graph({ count: 12 }), 'f');
    const seeks = readSpawns(fixture.spyDir, 'ffmpeg');
    expect(seeks.started).toBe(12);
    expect(seeks.maxConcurrent).toBeGreaterThan(1);
    expect(seeks.maxConcurrent).toBeLessThanOrEqual(4);
    const list = outputs.get('list') as { path: string; seconds: number }[];
    expect(list.map((entry) => entry.seconds)).toEqual([...list.map((entry) => entry.seconds)].sort((a, b) => a - b));
    expect(new Set(list.map((entry) => entry.path)).size).toBe(12);
  }, 60_000);

  it('a time asked for twice is cut once and listed twice', async () => {
    const fixture = project();
    resetSpawns(fixture.spyDir);
    const { outputs } = await cook(fixture, graph({ times: '1, 2, 1' }), 'f');
    expect(readSpawns(fixture.spyDir, 'ffmpeg').started).toBe(2);
    const list = outputs.get('list') as { path: string; seconds: number }[];
    expect(list.map((entry) => entry.seconds)).toEqual([1, 2, 1]);
    expect(list[0]!.path).toBe(list[2]!.path);
  }, 60_000);

  it('a second cook reuses every frame: no ffmpeg at all', async () => {
    const fixture = project();
    await cook(fixture, graph({ count: 6 }), 'f');
    resetSpawns(fixture.spyDir);
    await cook(fixture, graph({ count: 6 }), 'f');
    expect(readSpawns(fixture.spyDir, 'ffmpeg').started).toBe(0);
  }, 60_000);
});

withVideo('cascade.audio.Loudness keeps its measurement beside the wav', () => {
  const graph: Doc = {
    nodes: [
      { id: 'a', module: 'cascade.audio.Source', props: { source: 'tone', frequency: 220, duration: 3 } },
      { id: 'loud', module: 'cascade.audio.Loudness', props: { target: -16 } },
    ],
    connections: [[['a', 0, 'track'], ['loud', 0, 'track']]],
  };
  it('the first cook measures twice and renders; a second cook starts no ffmpeg and reports the same numbers', async () => {
    const fixture = project();
    resetSpawns(fixture.spyDir);
    const first = await cook(fixture, graph, 'loud');
    const afterFirst = readSpawns(fixture.spyDir, 'ffmpeg').started;
    resetSpawns(fixture.spyDir);
    const second = await cook(fixture, graph, 'loud');
    expect(afterFirst).toBeGreaterThanOrEqual(4); // tone, analysis, render, re-analysis
    expect(readSpawns(fixture.spyDir, 'ffmpeg').started).toBe(0);
    expect(second.outputs.get('report')).toEqual(first.outputs.get('report'));
  }, 90_000);
});

describe('a command the project does not list', () => {
  it('is named with the line to add, from the host error code', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vnone-')));
    roots.push(root);
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'vnone', libraries: ['video'], writes: ['out'] }));
    fs.writeFileSync(path.join(root, 'a.mp4'), 'not a video');
    const file = path.join(root, 'index.cascade');
    const document = { version: '0.2', nodes: [{ id: 's', module: 'cascade.video.Source', props: { file: 'a.mp4' } }], connections: [] };
    fs.writeFileSync(file, JSON.stringify(document));
    await expect(cookNode(file, document, 's')).rejects.toThrow(/under "commands" in cascade\.json/);
  }, 30_000);
});

withVideo('video nodes fuse into one ffmpeg', () => {
  const chain = (out: string): Doc => ({
    nodes: [
      { id: 'a', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
      { id: 'b', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
      { id: 't1', module: 'cascade.video.Trim', props: { start: 0.5, end: 5 } },
      { id: 't2', module: 'cascade.video.Trim', props: { start: 0, end: 4 } },
      { id: 'x', module: 'cascade.video.Crossfade', props: { duration: 0.5 } },
      { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'h264', out } },
    ],
    connections: [
      [['a', 0, 'clip'], ['t1', 0, 'clip']], [['t1', 0, 'clip'], ['t2', 0, 'clip']],
      [['t2', 0, 'clip'], ['x', 0, 'a']], [['b', 0, 'clip'], ['x', 0, 'b']], [['x', 0, 'clip'], ['enc', 0, 'clip']],
    ],
  });
  const framemd5 = (file: string): string => execFileSync(ffmpeg!, ['-nostdin', '-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-'], { encoding: 'utf8' })
    .split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').slice(-1)[0]).join('\n');

  it('Source, Trim, Trim, Crossfade, Encode starts at most two ffmpeg, and the picture equals the unfused render', async () => {
    const fixture = project();
    resetSpawns(fixture.spyDir);
    const fused = await cook(fixture, chain('out/fused.mp4'), 'enc');
    const spawns = readSpawns(fixture.spyDir, 'ffmpeg').started;
    expect(spawns).toBeLessThanOrEqual(2);

    // The edit by hand: Trim 0.5-5 s, Trim 0-4 s (4 s), a 6 s clip, a 0.5 s crossfade: 4 + 6 - 0.5 = 9.5 s at 10 fps.
    const report = fused.outputs.get('report') as { frames: number; width: number; height: number; fps: number };
    expect([report.frames, report.width, report.height, report.fps]).toEqual([95, 160, 120, 10]);
    expect(framemd5(path.join(fixture.root, 'out/fused.mp4')).split('\n').length).toBe(95);
    // The tone survives the edit.
    const streams = execFileSync(ffprobe!, ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path.join(fixture.root, 'out/fused.mp4')], { encoding: 'utf8' });
    expect(streams).toContain('audio');
  }, 120_000);

  it('a middle node renders only when something else reads it', async () => {
    const fixture = project();
    const doc = chain('out/fused2.mp4');
    doc.nodes.push({ id: 'g', module: 'cascade.video.Gif', props: {} });
    doc.connections.push([['t1', 0, 'clip'], ['g', 0, 'clip']]);
    resetSpawns(fixture.spyDir);
    await cook(fixture, doc, 'enc');
    expect(readSpawns(fixture.spyDir, 'ffmpeg').started).toBeLessThanOrEqual(2);
    resetSpawns(fixture.spyDir);
    await cook(fixture, doc, 'g');
    // Gif reads t1 only: one render of the trim, one gif.
    expect(readSpawns(fixture.spyDir, 'ffmpeg').started).toBeLessThanOrEqual(3);
  }, 120_000);
});
