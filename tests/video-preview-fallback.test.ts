import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';

/**
 * The Encode `preview` preset uses h264_videotoolbox; when that encoder is missing
 * or fails, the same encode runs again with the software H.264 settings and the
 * file still plays. ffmpeg is wrapped by a script that refuses h264_videotoolbox,
 * so the fallback is exercised on any machine. Skipped without ffmpeg and ffprobe.
 */

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const run = ffmpeg && ffprobe ? describe : describe.skip;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-video-preview-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

run('Encode preview preset', () => {
  it('falls back to software H.264 when VideoToolbox fails, and the output plays', async () => {
    const log = path.join(root, 'calls.log');
    const wrapper = path.join(root, 'ffmpeg-no-videotoolbox.sh');
    fs.writeFileSync(wrapper, `#!/bin/sh\ncase "$*" in *h264_videotoolbox*) echo "VT" >> "${log}"; echo "Unknown encoder 'h264_videotoolbox'" >&2; exit 1;; esac\nexec "${ffmpeg}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'preview', libraries: ['video'], writes: ['out'], commands: { ffmpeg: wrapper, ffprobe } }));
    execFileSync(ffmpeg!, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10', '-t', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(root, 'a.mp4')]);
    const file = path.join(root, 'index.cascade');
    const doc = {
      version: '0.2',
      nodes: [
        { id: 's', module: 'cascade.video.Source', props: { file: 'a.mp4' } },
        { id: 'e', module: 'cascade.video.Encode', props: { preset: 'preview', out: 'out/p.mp4', overwrite: true } },
      ],
      connections: [[['s', 0, 'clip'], ['e', 0, 'clip']]],
    };
    fs.writeFileSync(file, JSON.stringify(doc));
    await cookNode(file, doc, 'e');
    expect(fs.readFileSync(log, 'utf8').trim()).toBe('VT');
    const info = JSON.parse(execFileSync(ffprobe!, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,nb_read_frames', '-of', 'json', path.join(root, 'out/p.mp4')], { encoding: 'utf8' }));
    expect(info.streams[0].codec_name).toBe('h264');
    expect(Number(info.streams[0].nb_read_frames)).toBe(20);
  }, 60_000);
});
