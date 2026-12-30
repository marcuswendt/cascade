import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';
import { openProjectGraph } from '@/cli/projectRuntime';
import { ProjectRoot } from '../server/src/project.js';

/**
 * A film survives a stopped or failed encode. ffmpeg and ffprobe are scripts:
 * the fake ffmpeg writes half a file to its last argument and then, as the
 * `mode` file says, finishes, fails or hangs until it is stopped.
 */

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

type Mode = 'ok' | 'fail' | 'hang';

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-whole-output-'));
  roots.push(root);
  const script = (name: string, body: string) => {
    fs.writeFileSync(path.join(root, name), `#!${process.execPath}\n${body}`, { mode: 0o755 });
    return path.join(root, name);
  };
  const ffmpeg = script('fake-ffmpeg.cjs', `
const fs = require('node:fs'), path = require('node:path');
const mode = fs.readFileSync(path.join(__dirname, 'mode'), 'utf8');
const out = process.argv.at(-1).replace('%05d', '00000');
fs.appendFileSync(path.join(__dirname, 'calls.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
fs.writeFileSync(out, 'half');
fs.writeFileSync(path.join(__dirname, 'started'), String(process.pid));
if (mode === 'ok') fs.writeFileSync(out, 'whole film');
else if (mode === 'fail') { console.error('disk full'); process.exit(1); }
else setInterval(() => {}, 1000);
`);
  const ffprobe = script('fake-ffprobe.cjs', `
console.log(JSON.stringify({ streams: [{ codec_type: 'video', width: 64, height: 48, avg_frame_rate: '10/1', nb_frames: '3', duration: '0.3' }], format: { duration: '0.3' } }));
`);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'whole', libraries: ['video'], writes: ['out'], commands: { ffmpeg, ffprobe } }));
  fs.writeFileSync(path.join(root, 'a.mp4'), 'source');
  fs.mkdirSync(path.join(root, 'out'));
  const at = (name: string) => path.join(root, name);
  const calls = (): string[][] => fs.existsSync(at('calls.log')) ? fs.readFileSync(at('calls.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  return { root, at, calls, file: at('index.cascade'), mode: (mode: Mode) => { fs.rmSync(at('started'), { force: true }); fs.writeFileSync(at('mode'), mode); } };
}
type Fixture = ReturnType<typeof project>;

const read = (file: string) => fs.readFileSync(file, 'utf8');
/** Every file under a folder except the folder keepers and the encode stamps. */
const media = (folder: string): string[] => !fs.existsSync(folder) ? [] : fs.readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !/^\.keep$|\.key$|\.txt$/.test(entry.name)).map((entry) => entry.name).sort();

function graph(fixture: Fixture, node: { module: string; props: Record<string, unknown> }) {
  const document = {
    version: '0.2',
    nodes: [{ id: 's', module: 'cascade.video.Source', props: { file: 'a.mp4' } }, { id: 'n', ...node }],
    connections: [[['s', 0, 'clip'], ['n', 0, 'clip']]],
  };
  fs.writeFileSync(fixture.file, JSON.stringify(document));
  return document;
}
const single = (fixture: Fixture, module: string, props: Record<string, unknown>) => {
  const document = { version: '0.2', nodes: [{ id: 'n', module, props }], connections: [] };
  fs.writeFileSync(fixture.file, JSON.stringify(document));
  return document;
};

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 25));
  expect(done()).toBe(true);
}

/** Cook node `n` and stop it while ffmpeg is running. */
async function cancelMidway(fixture: Fixture, document: any): Promise<void> {
  fixture.mode('hang');
  const open = await openProjectGraph(fixture.file, document);
  const cooking = open.cook('n').then(() => 'completed', () => 'stopped');
  await until(() => fs.existsSync(fixture.at('started')));
  await open.dispose();
  expect(await cooking).toBe('stopped');
}

const encode = (props: Record<string, unknown> = {}) => ({ module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/film.mp4', overwrite: true, ...props } });
const gif = { module: 'cascade.video.Gif', props: { out: 'out/film.gif' } };

describe('a film in place of an older one', () => {
  for (const [name, node, film] of [['Encode', encode(), 'film.mp4'], ['Gif', gif, 'film.gif']] as const) {
    it(`${name}: a failed run leaves the old bytes and no temporary file`, async () => {
      const fixture = project();
      fs.writeFileSync(fixture.at(`out/${film}`), 'old film');
      fixture.mode('fail');
      await expect(cookNode(fixture.file, graph(fixture, node), 'n')).rejects.toThrow(/disk full/);
      expect(read(fixture.at(`out/${film}`))).toBe('old film');
      expect(media(fixture.at('out'))).toEqual([film]);
    });

    it(`${name}: a cancelled run leaves the old bytes and no temporary file`, async () => {
      const fixture = project();
      fs.writeFileSync(fixture.at(`out/${film}`), 'old film');
      await cancelMidway(fixture, graph(fixture, node));
      expect(read(fixture.at(`out/${film}`))).toBe('old film');
      expect(media(fixture.at('out'))).toEqual([film]);
    });

    it(`${name}: a finished run replaces the old film`, async () => {
      const fixture = project();
      fs.writeFileSync(fixture.at(`out/${film}`), 'old film');
      fixture.mode('ok');
      await cookNode(fixture.file, graph(fixture, node), 'n');
      expect(read(fixture.at(`out/${film}`))).toBe('whole film');
      expect(media(fixture.at('out'))).toEqual([film]);
      expect(path.extname(fixture.calls()[0]!.slice(-1)[0]!)).toBe(path.extname(film));
    });
  }
});

describe('a cache file from a stopped run', () => {
  const cache = '.cascade-cache/video';
  const cases = {
    'Gif (materialise)': { module: 'cascade.video.Gif', props: {} },
    'Frame (materialise)': { module: 'cascade.video.Frame', props: { index: 1 } },
    'Loop of a trimmed source (realise)': null,
  };
  for (const [name, node] of Object.entries(cases)) {
    it(`${name}: is not reused, and nothing is left`, async () => {
      const fixture = project();
      const document = node ? graph(fixture, node) : {
        version: '0.2',
        nodes: [{ id: 's', module: 'cascade.video.Source', props: { file: 'a.mp4', start: 1 } }, { id: 'n', module: 'cascade.video.Loop', props: { count: 2 } }],
        connections: [[['s', 0, 'clip'], ['n', 0, 'clip']]],
      };
      fs.writeFileSync(fixture.file, JSON.stringify(document));
      await cancelMidway(fixture, document);
      expect(media(fixture.at(cache))).toEqual([]);
      fixture.mode('fail');
      await expect(cookNode(fixture.file, document, 'n')).rejects.toThrow(/disk full/);
      expect(media(fixture.at(cache))).toEqual([]);
      fixture.mode('ok');
      await cookNode(fixture.file, document, 'n');
      const files = media(fixture.at(cache));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) expect(read(fixture.at(`${cache}/${file}`))).toBe('whole film');
      const spawned = fixture.calls().length;
      await cookNode(fixture.file, document, 'n');
      expect(fixture.calls()).toHaveLength(spawned);
    });
  }

  it('Source: a stopped frame extraction runs again, a finished one is reused', async () => {
    const fixture = project();
    const document = single(fixture, 'cascade.video.Source', { file: 'a.mp4', extractFrames: true });
    await cancelMidway(fixture, document);
    fixture.mode('ok');
    await cookNode(fixture.file, document, 'n');
    expect(fixture.calls()).toHaveLength(2);
    await cookNode(fixture.file, document, 'n');
    expect(fixture.calls()).toHaveLength(2);
  });
});

describe('Encode refuses missing frames', () => {
  const frames = (fixture: Fixture, numbers: number[]) => {
    fs.mkdirSync(fixture.at('frames'), { recursive: true });
    for (const number of numbers) fs.writeFileSync(fixture.at(`frames/f.${String(number).padStart(4, '0')}.png`), 'png');
  };
  const pattern = (fixture: Fixture, props: Record<string, unknown> = {}) => cookNode(fixture.file,
    single(fixture, 'cascade.video.Encode', { preset: 'h264', out: 'out/film.mp4', pattern: 'frames/f.%04d.png', ...props }), 'n');
  const list = (fixture: Fixture, value: unknown[]) => {
    const document = {
      version: '0.2',
      nodes: [{ id: 'l', module: 'project.List', props: {} }, { id: 'n', module: 'cascade.video.Encode', props: { preset: 'h264', out: 'out/film.mp4' } }],
      connections: [[['l', 0, 'list'], ['n', 0, 'frames']]],
    };
    fs.mkdirSync(fixture.at('nodes/List'), { recursive: true });
    fs.writeFileSync(fixture.at('nodes/List/index.ts'), `export const definition = { apiVersion: 1, label: 'List', runsOn: 'portable', inputs: {}, outputs: { list: { kind: 'data', type: 'array' } } } as const;
export function execute(context: any) { context.outputs.list.set(${JSON.stringify(value)}); }
`);
    fs.writeFileSync(fixture.file, JSON.stringify(document));
    return cookNode(fixture.file, document, 'n');
  };

  it('names the first gap in a pattern and starts no encode', async () => {
    const fixture = project();
    fixture.mode('ok');
    fs.writeFileSync(fixture.at('out/film.mp4'), 'old film');
    frames(fixture, [1, 2, 4, 5]);
    await expect(pattern(fixture)).rejects.toThrow(/frames\/f\.0003\.png is missing/);
    expect(read(fixture.at('out/film.mp4'))).toBe('old film');
    expect(fixture.calls()).toEqual([]);
  });

  it('names a missing first frame of a pattern', async () => {
    const fixture = project();
    fixture.mode('ok');
    frames(fixture, [2, 3]);
    await expect(pattern(fixture)).rejects.toThrow(/frames\/f\.0001\.png is missing/);
    await pattern(fixture, { startNumber: 2 });
  });

  it('takes the plain end of a pattern, and ignores earlier and unrelated files', async () => {
    const fixture = project();
    fixture.mode('ok');
    frames(fixture, [0, 3, 4, 5]);
    fs.writeFileSync(fixture.at('frames/f.0009.jpg'), 'other');
    fs.writeFileSync(fixture.at('frames/f.12.png'), 'other');
    await pattern(fixture, { startNumber: 3 });
    expect(read(fixture.at('out/film.mp4'))).toBe('whole film');
  });

  it('names a missing file in a wired list', async () => {
    const fixture = project();
    fixture.mode('ok');
    frames(fixture, [1, 3]);
    await expect(list(fixture, ['frames/f.0001.png', { path: 'frames/f.0002.png' }, 'frames/f.0003.png'])).rejects.toThrow(/frame 2 of 3, frames\/f\.0002\.png, is missing/);
    expect(fixture.calls()).toEqual([]);
  });

  it('names an entry of a wired list that carries no file', async () => {
    const fixture = project();
    fixture.mode('ok');
    frames(fixture, [1, 3]);
    await expect(list(fixture, ['frames/f.0001.png', null, 'frames/f.0003.png'])).rejects.toThrow(/frame 2 of 3 carries no file/);
  });

  it('tells ffmpeg to fail on a frame it cannot check itself (absolute paths)', async () => {
    const fixture = project();
    fixture.mode('ok');
    frames(fixture, [1, 2]);
    await list(fixture, ['frames/f.0001.png', 'frames/f.0002.png']);
    expect(fixture.calls()[0]).not.toContain('-xerror');
    await list(fixture, [fixture.at('frames/f.0001.png'), fixture.at('frames/f.0002.png')]);
    expect(fixture.calls()[1]).toContain('-xerror');
  });
});

describe('ShellRunOptions.output', () => {
  const run = (fixture: Fixture, output: string, args = [output], options = {}) => new ProjectRoot(fixture.root).shell.run('ffmpeg', args, { output, ...options });

  it('writes through a link inside the project and keeps the file mode', async () => {
    const fixture = project();
    fixture.mode('ok');
    fs.writeFileSync(fixture.at('out/real.mp4'), 'old film', { mode: 0o640 });
    fs.symlinkSync('real.mp4', fixture.at('out/link.mp4'));
    await run(fixture, 'out/link.mp4');
    expect(fs.lstatSync(fixture.at('out/link.mp4')).isSymbolicLink()).toBe(true);
    expect(read(fixture.at('out/real.mp4'))).toBe('whole film');
    expect(fs.statSync(fixture.at('out/real.mp4')).mode & 0o777).toBe(0o640);
  });

  it('never renames over a write-protected file, a file outside the project, or an input of the same command', async () => {
    const fixture = project();
    fixture.mode('ok');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-whole-outside-'));
    roots.push(outside);
    fs.writeFileSync(fixture.at('out/locked.mp4'), 'old film', { mode: 0o444 });
    expect((await run(fixture, 'out/locked.mp4')).code).not.toBe(0);
    expect(read(fixture.at('out/locked.mp4'))).toBe('old film');
    const beyond = path.join(outside, 'film.mp4');
    await run(fixture, beyond);
    await run(fixture, 'out/same.mp4', ['-i', 'out/same.mp4', 'out/same.mp4']);
    // Run as given, exactly as without the option.
    expect(fixture.calls().map((call) => call[call.length - 1])).toEqual(['out/locked.mp4', beyond, 'out/same.mp4']);
    expect(media(outside)).toEqual(['film.mp4']);
  });

  it('refuses an output that is not a string', async () => {
    const fixture = project();
    await expect(run(fixture, 7 as never, [])).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('cleans up when the process running it is stopped', async () => {
    const fixture = project();
    fixture.mode('hang');
    fs.writeFileSync(fixture.at('out/film.mp4'), 'old film');
    const host = fixture.at('host.mts');
    fs.writeFileSync(host, `import { ProjectRoot } from ${JSON.stringify(path.resolve(import.meta.dirname, '../server/src/project.ts'))};
await new ProjectRoot(${JSON.stringify(fixture.root)}).shell.run('ffmpeg', ['out/film.mp4'], { output: 'out/film.mp4' });
`);
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), host], { stdio: 'ignore' });
    const ended = new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
    await until(() => fs.existsSync(fixture.at('started')) && read(fixture.at('started')) !== '');
    const pid = Number(read(fixture.at('started')));
    child.kill('SIGTERM');
    expect(await ended).toBe('SIGTERM');
    expect(read(fixture.at('out/film.mp4'))).toBe('old film');
    expect(media(fixture.at('out'))).toEqual(['film.mp4']);
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  });
});
