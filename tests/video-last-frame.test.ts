/**
 * The end of a clip: cascade.video.Frame at the last index and
 * cascade.video.Frames past the last frame's start gave a path with no file.
 * The frames before it must stay the ones the plain seek gives. Skips without ffmpeg.
 */
import { afterEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { cook, ffmpeg, project, removeRoots, withVideo } from './mocks/videoProject';

afterEach(removeRoots);

const SOURCE = 'testsrc2=size=160x120:rate=';
/** name, ffmpeg output arguments after the source, source rate, frames in the file, its average rate as Source rounds it. */
const CLIPS = [
  ['whole.mp4', ['-frames:v', '12'], '12', 12, 12],
  ['ntsc.mp4', ['-frames:v', '20'], '30000/1001', 20, 29.97],
  // Frames 5-12 and 20 dropped: 24 frames unevenly spaced over 33 ticks of 1/30 s.
  ['variable.mp4', ['-vf', "select='not(between(n,5,12))*not(eq(n,20))'", '-fps_mode', 'vfr', '-frames:v', '24'], '30', 24, 21.818],
  // No stored frame count, and the longer sound makes the count an estimate far past the picture.
  ['estimate.mkv', ['-f', 'lavfi', '-i', 'sine=duration=4', '-frames:v', '10', '-c:a', 'aac'], '10', 10, 10],
] as const;

withVideo('the last frame of a clip', () => {
  /** One md5 per picture, in RGB. */
  const pictures = (args: string[]): string[] => execFileSync(ffmpeg!,
    ['-nostdin', '-v', 'error', ...args, '-map', '0:v:0', '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'framemd5', '-'], { encoding: 'utf8' })
    .split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').pop()!.trim());

  for (const [name, args, rate, count, fps] of CLIPS) {
    it(`Frame and Frames reach it, and earlier frames are the plain seek's (${name})`, async () => {
      const fixture = project();
      const clip = path.join(fixture.root, name);
      execFileSync(ffmpeg!, ['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', SOURCE + rate, ...args, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', clip]);
      const all = pictures(['-i', clip]);
      expect(all).toHaveLength(count);
      const frame = async (index: number) => {
        const { outputs } = await cook(fixture, { nodes: [{ id: 'f', module: 'cascade.video.Frame', props: { file: name, index } }], connections: [] }, 'f');
        return pictures(['-i', path.join(fixture.root, (outputs.get('image') as { path: string }).path)])[0];
      };
      expect(await frame(count - 1)).toBe(all[count - 1]);
      expect(await frame(9999)).toBe(all[count - 1]);
      for (const index of [0, 3, count - 3]) {
        expect(await frame(index)).toBe(pictures(['-ss', ((index + 0.5) / fps).toFixed(3), '-i', clip, '-frames:v', '1'])[0]);
      }
      const { outputs } = await cook(fixture, { nodes: [{ id: 'f', module: 'cascade.video.Frames', props: { file: name, times: '99' } }], connections: [] }, 'f');
      const [last] = outputs.get('list') as { path: string }[];
      expect(pictures(['-i', path.join(fixture.root, last!.path)])[0]).toBe(all[count - 1]);
    }, 90_000);
  }
});
