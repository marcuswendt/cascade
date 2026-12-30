/**
 * A stopped or failed encode leaves the previous film as it was, and a frame
 * that is missing or does not decode is refused by number. ffmpeg is a script
 * that writes some bytes to its output and then dies, or hangs, except where
 * what ffmpeg makes of a damaged frame is the point.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeSequence } from '@/cli/encode';
import { createNodeAssetCapability } from '@/cli/nodeAssets';
import { clearPartial, markPartial } from '@/cli/sequenceMark';
import { ProjectRoot } from '../server/src/project';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-encode-'));
const at = (name: string) => path.join(root, name);
const originalPath = process.env.PATH;
const options = { root, sequence: { prefix: 'r/a', width: 4, extension: '.png' }, frames: [1, 2, 3], fps: 30, file: 'r/a.mp4', codec: 'h264' as const };

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

/** An `ffmpeg` whose last argument gets half a film. */
function fakeFfmpeg(then: string): void {
  fs.writeFileSync(at('ffmpeg'), `#!/bin/sh\nfor last; do :; done\nprintf half > "$last"\n${then}\n`, { mode: 0o755 });
}

beforeAll(async () => {
  fs.mkdirSync(at('r'));
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#c33' } }).png().toBuffer();
  for (const frame of [1, 2, 3]) fs.writeFileSync(at(`r/a.000${frame}.png`), png);
  fs.writeFileSync(at('r/a.mp4'), 'old film');
  process.env.PATH = `${root}${path.delimiter}${originalPath}`;
});
afterAll(() => {
  process.env.PATH = originalPath;
  fs.rmSync(root, { recursive: true, force: true });
});

const filmUntouched = () => {
  expect(fs.readFileSync(at('r/a.mp4'), 'utf8')).toBe('old film');
  expect(fs.readdirSync(at('r')).filter((name) => name.includes('mp4'))).toEqual(['a.mp4']);
};

describe('encoding a film', () => {
  it('keeps the old film when ffmpeg dies midway', async () => {
    fakeFfmpeg('exit 1');
    await expect(encodeSequence(options)).rejects.toThrow(/ffmpeg failed/);
    filmUntouched();
  });

  /** Encode in a process of its own, SIGINT its group once ffmpeg has started, and wait for it to end. */
  async function interrupt(before = ''): Promise<void> {
    fakeFfmpeg('exec sleep 30');
    const script = at('encode.mts');
    const source = fileURLToPath(new URL('../src/cli/encode.ts', import.meta.url));
    fs.writeFileSync(script, `import fs from 'node:fs';\nimport { encodeSequence } from ${JSON.stringify(source)};\n${before}\nawait encodeSequence(${JSON.stringify(options)}).catch(() => {});\n`);
    const child = spawn(fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url)), [script], { detached: true, stdio: 'ignore' });
    const ended = new Promise((resolve) => child.once('exit', resolve));
    const started = () => fs.readdirSync(at('r')).some((name) => name.includes('mp4') && name !== 'a.mp4')
      || fs.readFileSync(at('r/a.mp4'), 'utf8') !== 'old film';
    while (!started()) await new Promise((resolve) => setTimeout(resolve, 20));
    process.kill(-child.pid!, 'SIGINT');
    await ended;
  }

  it('keeps the old film when the run is interrupted', async () => {
    await interrupt();
    filmUntouched();
  }, 30_000);

  it('lets another SIGINT handler of the process finish its own shutdown', async () => {
    const done = JSON.stringify(at('shutdown'));
    await interrupt(`process.once('SIGINT', () => setTimeout(() => { fs.writeFileSync(${done}, 'done'); process.exit(0); }, 200));`);
    expect(fs.existsSync(at('shutdown'))).toBe(true);
    filmUntouched();
  }, 30_000);

  it('replaces the film when the encode finishes', async () => {
    fakeFfmpeg('exit 0');
    await encodeSequence({ ...options, file: 'r/b.mp4' });
    expect(fs.readFileSync(at('r/b.mp4'), 'utf8')).toBe('half');
    fs.rmSync(at('r/b.mp4'));
  });

  it('writes through a link to the film it points at', async () => {
    fakeFfmpeg('exit 0');
    fs.mkdirSync(at('elsewhere'));
    fs.writeFileSync(at('elsewhere/film.mp4'), 'old film');
    fs.symlinkSync(at('elsewhere/film.mp4'), at('r/link.mp4'));
    await encodeSequence({ ...options, file: 'r/link.mp4' });
    expect(fs.lstatSync(at('r/link.mp4')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(at('elsewhere/film.mp4'), 'utf8')).toBe('half');
    fs.rmSync(at('r/link.mp4'));
  });

  it('refuses a missing and an empty frame by number, before ffmpeg', async () => {
    fakeFfmpeg('exit 0');
    const whole = fs.readFileSync(at('r/a.0002.png'));
    fs.writeFileSync(at('r/a.0002.png'), '');
    await expect(encodeSequence(options)).rejects.toThrow(/frame 2 is empty/);
    fs.rmSync(at('r/a.0002.png'));
    await expect(encodeSequence(options)).rejects.toThrow(/frame 2 is missing/);
    fs.writeFileSync(at('r/a.0002.png'), whole);
    filmUntouched();
  });

  it.skipIf(!hasFfmpeg).each(['.png', '.jpg'])('names a truncated %s frame, which ffmpeg alone would skip or half draw', async (extension) => {
    fs.rmSync(at('ffmpeg'), { force: true });
    const pixels = Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, index) => (index * 7919) % 251));
    const whole = await sharp(pixels, { raw: { width: 64, height: 64, channels: 3 } }).toFormat(extension === '.png' ? 'png' : 'jpeg').toBuffer();
    for (const frame of [1, 2, 3]) fs.writeFileSync(at(`r/t.000${frame}${extension}`), whole);
    const film = { ...options, sequence: { prefix: 'r/t', width: 4, extension } };
    await encodeSequence({ ...film, file: 'r/t.mp4' });
    fs.rmSync(at('r/t.mp4'));
    fs.writeFileSync(at(`r/t.0002${extension}`), whole.subarray(0, whole.length >> 1));
    await expect(encodeSequence(film)).rejects.toThrow(/frame 2 is unreadable/);
    filmUntouched();
  });
});

describe('the mark of a stopped sequence', () => {
  const marked = () => fs.existsSync(at('r/c.partial'));
  const frame = at('r/c.0001.png');

  it('stays until a run covering its range finishes', async () => {
    await markPartial(frame, { start: 1, end: 240 });
    await markPartial(frame, { start: 1, end: 10 });
    await clearPartial([frame], { start: 1, end: 10 });
    expect(marked()).toBe(true);
    await clearPartial([frame], { start: 1, end: 240, step: 2 });
    expect(marked()).toBe(true);
    await clearPartial([frame], { start: 1, end: 240 });
    expect(marked()).toBe(false);
  });

  it('keeps an earlier, wider range when several workers write it at once', async () => {
    await markPartial(frame, { start: 1, end: 240 });
    await Promise.all(Array.from({ length: 40 }, () => markPartial(frame, { start: 1, end: 10 })));
    expect(JSON.parse(fs.readFileSync(at('r/c.partial'), 'utf8'))).toEqual({ start: 1, end: 240, step: 1 });
    expect(fs.readdirSync(at('r')).filter((name) => name.startsWith('c.'))).toEqual(['c.partial']);
  });

  it('is not listed as a frame', async () => {
    fs.writeFileSync(frame, 'frame');
    await markPartial(frame, { start: 1, end: 1 });
    const assets = createNodeAssetCapability(new ProjectRoot(root));
    expect(await assets.list!('r/c.*')).toEqual(['r/c.0001.png']);
  });
});
