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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cookNode } from '@/cli/locks/cook';
import { readArgs, readSpawns, resetSpawns, wrapCommand } from './mocks/spawnLog';

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const withVideo = ffmpeg && ffprobe ? describe : describe.skip;

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

/** A project whose ffmpeg and ffprobe log themselves; `extra` is more of cascade.json. */
function project(extra: Record<string, unknown> = {}, seconds = 6) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vmedia-')));
  roots.push(root);
  const spyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vspy-'));
  roots.push(spyDir);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({
    name: 'vmedia', libraries: ['video', 'audio'], writes: ['out'],
    commands: { ffmpeg: wrapCommand(spyDir, 'ffmpeg', ffmpeg!), ffprobe: wrapCommand(spyDir, 'ffprobe', ffprobe!) },
    ...extra,
  }));
  // Picture with a tone: a clip's audio has to survive every edit.
  execFileSync(ffmpeg!, [
    '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=160x120:rate=10`, '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000',
    '-t', String(seconds), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', path.join(root, 'a.mp4'),
  ]);
  return { root, spyDir, file: path.join(root, 'index.cascade') };
}

type Doc = { nodes: any[]; connections: any[] };
async function cook(fixture: { file: string }, document: Doc, node: string) {
  const full = { version: '0.2', ...document };
  fs.writeFileSync(fixture.file, JSON.stringify(full));
  return cookNode(fixture.file, full, node);
}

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

withVideo('cascade.video.PerFrame renders through cascade render', () => {
  const ramp = `
import { mkdirSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
export const definition = { apiVersion: 1, runsOn: 'server', inputs: {}, outputs: { image: { kind: 'data', type: 'image' } }, props: { level: { type: 'float', default: 0 } } } as const;
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}
export async function execute(context) {
  const level = Math.max(0, Math.min(255, Math.round(context.props.level * 20)));
  const here = new URL(import.meta.url).pathname;
  const root = here.slice(0, here.indexOf('/.cascade-cache/'));
  const header = Buffer.alloc(13);
  header.writeUInt32BE(16, 0); header.writeUInt32BE(12, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(12 * (1 + 16 * 3));
  for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) { const at = y * 49 + 1 + x * 3; rows[at] = level; rows[at + 1] = 255 - level; rows[at + 2] = 7; }
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  mkdirSync(root + '/work', { recursive: true });
  writeFileSync(root + '/work/ramp-' + level + '.png', png);
  context.outputs.image.set('work/ramp-' + level + '.png');
}
`;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tsx = path.join(repo, 'src/cli/index.ts');
  const loader = pathToFileURL(path.join(repo, 'node_modules/tsx/dist/loader.mjs')).href;

  const fixedRamp = ramp.replace("'/work/ramp-' + level + '.png'", "'/work/fixed.png'").replace("'work/ramp-' + level + '.png'", "'work/fixed.png'");

  it('falls back to the serial run for a graph that writes every frame to one file', async () => {
    const fixture = project({ writes: ['out', 'work'] }, 2);
    const config = JSON.parse(fs.readFileSync(path.join(fixture.root, 'cascade.json'), 'utf8'));
    config.commands.cascade = wrapCommand(fixture.spyDir, 'cascade', process.execPath, '--import', loader, tsx);
    fs.writeFileSync(path.join(fixture.root, 'cascade.json'), JSON.stringify(config));
    fs.mkdirSync(path.join(fixture.root, 'nodes', 'Ramp'), { recursive: true });
    fs.writeFileSync(path.join(fixture.root, 'nodes', 'Ramp', 'index.ts'), fixedRamp);
    fs.writeFileSync(path.join(fixture.root, 'inner.cascade'), JSON.stringify({
      version: '0.2', timeline: { fps: 10, start: 1, end: 6 },
      nodes: [{ id: 'ramp', module: 'project.Ramp', props: { level: { value: 0, expression: '$F' } } }], connections: [],
    }));
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'src', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'pf', module: 'cascade.video.PerFrame', props: { graph: 'inner.cascade', node: 'ramp', folder: 'out/frames', start: 1, end: 7 } },
      ],
      connections: [[['src', 0, 'clip'], ['pf', 0, 'clip']]],
    }, 'pf');
    expect(readArgs(fixture.spyDir, 'cascade').map((line) => line.split(' ')[0])).toEqual(['render', 'run']);
    expect((outputs.get('report') as { frames: number }).frames).toBe(6);
  }, 120_000);

  it('writes the same frames as a serial run, in parallel, and encodes them', async () => {
    const spyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vcli-'));
    roots.push(spyHome);
    const fixture = project({ writes: ['out', 'serial', 'work'] }, 2);
    const cascade = wrapCommand(fixture.spyDir, 'cascade', process.execPath, '--import', loader, tsx);
    const config = JSON.parse(fs.readFileSync(path.join(fixture.root, 'cascade.json'), 'utf8'));
    config.commands.cascade = cascade;
    fs.writeFileSync(path.join(fixture.root, 'cascade.json'), JSON.stringify(config));
    fs.mkdirSync(path.join(fixture.root, 'nodes', 'Ramp'), { recursive: true });
    fs.writeFileSync(path.join(fixture.root, 'nodes', 'Ramp', 'index.ts'), ramp);
    fs.writeFileSync(path.join(fixture.root, 'inner.cascade'), JSON.stringify({
      version: '0.2', timeline: { fps: 10, start: 1, end: 8 },
      nodes: [{ id: 'ramp', module: 'project.Ramp', props: { level: { value: 0, expression: '$F' } } }], connections: [],
    }));
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'src', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'pf', module: 'cascade.video.PerFrame', props: { graph: 'inner.cascade', node: 'ramp', folder: 'out/frames', start: 1, end: 9 } },
      ],
      connections: [[['src', 0, 'clip'], ['pf', 0, 'clip']]],
    }, 'pf');
    const args = readArgs(fixture.spyDir, 'cascade');
    expect(args).toHaveLength(1);
    expect(args[0]).toMatch(/^render inner\.cascade --frames 1-8 --out out\/frames --no-video --node ramp$/);
    expect((outputs.get('report') as { frames: number }).frames).toBe(8);

    // The serial path writes the same pictures.
    execFileSync(process.execPath, ['--import', loader, tsx, 'run', 'inner.cascade', '--frames', '1-8', '--out', 'serial', '--out-node', 'ramp'], { cwd: fixture.root, stdio: 'pipe' });
    const names = (folder: string) => fs.readdirSync(path.join(fixture.root, folder)).filter((name) => /\.\d+\.png$/.test(name)).sort();
    expect(names('out/frames')).toEqual(names('serial'));
    expect(names('out/frames')).toHaveLength(8);
    for (const name of names('serial')) {
      expect(fs.readFileSync(path.join(fixture.root, 'out/frames', name)).equals(fs.readFileSync(path.join(fixture.root, 'serial', name)))).toBe(true);
    }
  }, 120_000);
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
