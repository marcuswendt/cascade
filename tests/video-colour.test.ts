/**
 * The colours of a film are the colours of its frames. Red, green and blue
 * swatches go through every format both encoders write (`encodeSequence` for
 * the CLI, `cascade.video.Encode` for graphs), are read back as BT.709, the way
 * an HD player reads them, and must be within 3 levels; the tags must say the same.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeSequence } from '@/cli/encode';
import { cookNode } from '@/cli/locks/cook';

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const encoders = ffmpeg ? execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }) : '';

const SWATCHES = [[230, 40, 40], [0, 180, 80], [40, 70, 230]];
const [W, H, FRAMES, FPS] = [192, 64, 3, 10];
const BT709 = { color_range: 'tv', color_space: 'bt709', color_transfer: 'iec61966-2-1', color_primaries: 'bt709' };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-colour-'));
const at = (name: string) => path.join(root, name);
const run = (...args: string[]) => execFileSync(ffmpeg!, ['-nostdin', '-y', '-loglevel', 'error', ...args]);

const probe = (file: string) => JSON.parse(execFileSync(ffprobe!, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries',
  'stream=width,height,r_frame_rate,nb_read_frames,color_range,color_space,color_transfer,color_primaries', '-of', 'json', at(file)], { encoding: 'utf8' })).streams[0];

/** The middle of each swatch, RGBA, with the film read as BT.709 whatever its tags say. */
function readAs709(file: string, width = W, height = H): number[][] {
  const raw = run('-i', at(file), '-frames:v', '1', '-vf', 'setparams=colorspace=bt709:range=tv,scale=in_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=rgba', '-f', 'rawvideo', '-');
  return SWATCHES.map((_, index) => {
    const offset = (Math.floor(height / 4) * width + Math.floor((index + 0.5) * width / 3)) * 4;
    return [...raw.subarray(offset, offset + 4)];
  });
}

function expectSwatches(file: string, width = W, height = H): void {
  const seen = readAs709(file, width, height);
  const worst = Math.max(...SWATCHES.flatMap((swatch, index) => swatch.map((value, channel) => Math.abs(value - seen[index]![channel]!))));
  expect(worst, `${file} read as BT.709: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(3);
}

function expectFilm(file: string, width = W, height = H): void {
  expectSwatches(file, width, height);
  expect(probe(file)).toMatchObject({ ...BT709, width, height, r_frame_rate: `${FPS}/1`, nb_read_frames: String(FRAMES) });
}

(ffmpeg && ffprobe ? describe : describe.skip)('film colour', () => {
  beforeAll(async () => {
    fs.mkdirSync(at('r'));
    fs.writeFileSync(at('cascade.json'), JSON.stringify({ name: 'colour-test', libraries: ['video'], writes: ['out'], commands: { ffmpeg, ffprobe } }));
    // `s` is opaque, `a` is transparent in its lower half, `j` is JPEG (full-range BT.601 in the file).
    const pixels = (lower: number) => Buffer.from(Array.from({ length: W * H }, (_, i) => [...SWATCHES[Math.floor((i % W) / (W / 3))]!, i < W * H / 2 ? 255 : lower]).flat());
    const image = (lower: number) => sharp(pixels(lower), { raw: { width: W, height: H, channels: 4 } });
    for (let frame = 1; frame <= FRAMES; frame += 1) {
      await image(255).removeAlpha().png().toFile(at(`r/s.000${frame}.png`));
      await image(0).png().toFile(at(`r/a.000${frame}.png`));
      await image(255).removeAlpha().jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toFile(at(`r/j.000${frame}.jpg`));
    }
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const sequence = (name: string, codec: 'h264' | 'prores', file: string, extra: { scale?: number; extension?: string } = {}) => encodeSequence({
    root, sequence: { prefix: `r/${name}`, width: 4, extension: extra.extension ?? '.png' }, frames: [1, 2, 3], fps: FPS, file, codec, scale: extra.scale,
  });

  describe('encodeSequence', () => {
    it('H.264', async () => { await sequence('s', 'h264', 'out/cli.mp4'); expectFilm('out/cli.mp4'); });
    it('H.264 at half size', async () => { await sequence('s', 'h264', 'out/half.mp4', { scale: 0.5 }); expectFilm('out/half.mp4', W / 2, H / 2); });
    it('H.264 from JPEG frames', async () => { await sequence('j', 'h264', 'out/jpeg.mp4', { extension: '.jpg' }); expectFilm('out/jpeg.mp4'); });
    it('ProRes 422 HQ', async () => { await sequence('s', 'prores', 'out/cli.mov'); expectFilm('out/cli.mov'); });
    it('ProRes 4444 keeps alpha', async () => {
      expect((await sequence('a', 'prores', 'out/alpha.mov')).pixelFormat).toBe('yuva444p10le');
      expectFilm('out/alpha.mov');
      expectAlpha('out/alpha.mov');
    });
  });

  function expectAlpha(file: string): void {
    const raw = run('-i', at(file), '-frames:v', '1', '-vf', 'format=rgba', '-f', 'rawvideo', '-');
    expect(raw[(8 * W + 32) * 4 + 3]).toBeGreaterThan(250);
    expect(raw[((H - 8) * W + 32) * 4 + 3]).toBeLessThan(5);
  }

  async function encode(props: Record<string, unknown>): Promise<void> {
    const document = { version: '0.2', nodes: [{ id: 'enc', module: 'cascade.video.Encode', props: { fps: FPS, ...props } }], connections: [] };
    fs.writeFileSync(at('index.cascade'), JSON.stringify(document));
    await cookNode(at('index.cascade'), document as never, 'enc');
  }
  const frames = (name: string) => ({ pattern: `r/${name}.%04d.png`, startNumber: 1 });

  describe('cascade.video.Encode', () => {
    it.each(['h264', 'preview', 'social-4x5'])('%s', async (preset) => {
      await encode({ preset, ...frames('s'), out: `out/${preset}.mp4`, size: [W, H] });
      expectFilm(`out/${preset}.mp4`);
    });
    it('prores4444 keeps alpha', async () => {
      await encode({ preset: 'prores4444', ...frames('a'), out: 'out/node.mov' });
      expectFilm('out/node.mov');
      expectAlpha('out/node.mov');
    });
    it.runIf(encoders.includes('hevc_videotoolbox'))('hevc-alpha keeps alpha', async () => {
      await encode({ preset: 'hevc-alpha', ...frames('a'), out: 'out/hevc.mov' });
      expectFilm('out/hevc.mov');
      expectAlpha('out/hevc.mov');
    });
    it.runIf(encoders.includes('hevc_videotoolbox'))('hevc-alpha from a tagged film', async () => {
      await sequence('s', 'h264', 'out/source.mp4');
      await encode({ preset: 'hevc-alpha', file: 'out/source.mp4', out: 'out/refilm.mov' });
      expectFilm('out/refilm.mov');
    });
    it('converts a film stored as RGB', async () => {
      run('-framerate', String(FPS), '-i', at('r/s.%04d.png'), '-c:v', 'png', at('rgb.mov'));
      await encode({ preset: 'h264', file: 'rgb.mov', out: 'out/rgb.mp4' });
      expectFilm('out/rgb.mp4');
    });
    it('keeps the pixels and tags of a film that is already YUV, and claims nothing for an untagged one', async () => {
      await encode({ preset: 'h264', ...frames('s'), out: 'out/tagged.mp4' });
      await encode({ preset: 'h264', file: 'out/tagged.mp4', out: 'out/again.mp4' });
      expectFilm('out/again.mp4');
      run('-framerate', String(FPS), '-i', at('r/s.%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', at('untagged.mp4'));
      await encode({ preset: 'h264', file: 'untagged.mp4', out: 'out/untagged.mp4' });
      expect(probe('out/untagged.mp4').color_space).toBeUndefined();
      const [before, after] = [readAs709('untagged.mp4').flat(), readAs709('out/untagged.mp4').flat()];
      expect(Math.max(...before.map((value, index) => Math.abs(value - after[index]!)))).toBeLessThanOrEqual(3);
    });
  });
});
