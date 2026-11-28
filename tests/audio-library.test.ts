import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';

/** The `cascade.audio.*` library through ffmpeg. Skipped when ffmpeg or ffprobe is missing. */

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const run = ffmpeg && ffprobe ? describe : describe.skip;

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-audio-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({
    name: 'audio-test', libraries: ['video', 'audio'], writes: ['out'], commands: { ffmpeg, ffprobe },
  }));
  execFileSync(ffmpeg!, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10', '-t', '3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(root, 'a.mp4')]);
  return { root, file: path.join(root, 'index.cascade') };
}

type Doc = { nodes: any[]; connections: any[] };
async function cook(fixture: { root: string; file: string }, document: Doc, node: string) {
  const full = { version: '0.2', ...document };
  fs.writeFileSync(fixture.file, JSON.stringify(full));
  return cookNode(fixture.file, full, node);
}

const streams = (root: string, file: string) => JSON.parse(execFileSync(ffprobe!, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path.join(root, file)], { encoding: 'utf8' }));

run('cascade.audio library', () => {
  it('Source makes a test tone of the asked length', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, { nodes: [{ id: 'tone', module: 'cascade.audio.Source', props: { source: 'tone', frequency: 220, duration: 2 } }], connections: [] }, 'tone');
    const info = outputs.get('info') as { duration: number; sampleRate: number; channels: number };
    expect(info.duration).toBeGreaterThan(1.95);
    expect(info.duration).toBeLessThan(2.1);
    expect([info.sampleRate, info.channels]).toEqual([48000, 2]);
  }, 30_000);

  it('Fade then Mux puts a faded bed under a clip, as long as the clip, and Encode keeps it', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'clip', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'tone', module: 'cascade.audio.Source', props: { source: 'tone', duration: 5, gain: -12 } },
        { id: 'fade', module: 'cascade.audio.Fade', props: { fadeIn: 0.5, fadeOut: 1 } },
        { id: 'mux', module: 'cascade.audio.Mux' },
        { id: 'enc', module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/sound.mp4' } },
      ],
      connections: [
        [['tone', 0, 'track'], ['fade', 0, 'track']],
        [['clip', 0, 'clip'], ['mux', 0, 'clip']], [['fade', 0, 'track'], ['mux', 0, 'track']],
        [['mux', 0, 'clip'], ['enc', 0, 'clip']],
      ],
    }, 'enc');
    expect(outputs.get('file')).toBe('out/sound.mp4');
    const info = streams(fixture.root, 'out/sound.mp4');
    expect(info.streams.map((s: any) => s.codec_type).sort()).toEqual(['audio', 'video']);
    expect(Number(info.format.duration)).toBeGreaterThan(2.8);
    expect(Number(info.format.duration)).toBeLessThan(3.3);
  }, 90_000);

  it('Fade names the fix when the fades are longer than the track', async () => {
    const fixture = project();
    await expect(cook(fixture, {
      nodes: [
        { id: 'tone', module: 'cascade.audio.Source', props: { source: 'tone', duration: 1 } },
        { id: 'fade', module: 'cascade.audio.Fade', props: { fadeIn: 0.8, fadeOut: 0.8 } },
      ],
      connections: [[['tone', 0, 'track'], ['fade', 0, 'track']]],
    }, 'fade')).rejects.toThrow(/longer than the track.*Shorten a fade/);
  }, 30_000);

  it('Mix layers two tracks with gains and Loudness sets -16 LUFS within 1 LU', async () => {
    const fixture = project();
    const { outputs } = await cook(fixture, {
      nodes: [
        { id: 'a', module: 'cascade.audio.Source', props: { source: 'tone', frequency: 220, duration: 4 } },
        { id: 'b', module: 'cascade.audio.Source', props: { source: 'tone', frequency: 330, duration: 3 } },
        { id: 'mix', module: 'cascade.audio.Mix', props: { gains: '0,-6', delays: '0,0.5' } },
        { id: 'loud', module: 'cascade.audio.Loudness', props: { target: -16 } },
      ],
      connections: [
        [['a', 0, 'track'], ['mix', 0, 'input_0']], [['b', 0, 'track'], ['mix', 0, 'input_1']],
        [['mix', 0, 'track'], ['loud', 0, 'track']],
      ],
    }, 'loud');
    const report = outputs.get('report') as { file: string; inputLufs: number; outputLufs: number; targetLufs: number };
    expect(Math.abs(report.outputLufs - -16)).toBeLessThan(1);
    expect(report.inputLufs).not.toBeCloseTo(report.outputLufs, 0);
    // The measurement is kept beside the wav: a second cook reports the same without an analysis pass.
    expect(fs.existsSync(path.join(fixture.root, `${report.file}.measure.json`))).toBe(true);
    const again = await cook(fixture, JSON.parse(fs.readFileSync(fixture.file, 'utf8')), 'loud');
    expect(again.outputs.get('report')).toEqual(report);
  }, 90_000);
});
