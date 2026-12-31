/**
 * PerFrame through `cascade render`: real CLI runs, the slowest of the video
 * tests, so they have a file (and a worker) of their own beside
 * video-media.test.ts. Skips without ffmpeg.
 */
import { afterEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readArgs, wrapCommand } from './mocks/spawnLog';
import { cook, project, removeRoots, roots, withVideo } from './mocks/videoProject';

afterEach(removeRoots);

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

    // The frames go into the clip as BT.709 and say so, so Encode passes them on right.
    const clip = path.join(fixture.root, (outputs.get('clip') as { path: string }).path);
    expect(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_range,color_space,color_transfer,color_primaries', '-of', 'csv=p=0', clip], { encoding: 'utf8' }).trim()).toBe('tv,bt709,iec61966-2-1,bt709');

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
