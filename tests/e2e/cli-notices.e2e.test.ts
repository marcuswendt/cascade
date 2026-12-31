/**
 * What a node says with `context.warn`, as the command line shows it: in the
 * JSON as `notices`, and to people once per command, however many frames,
 * cells or render workers say it. Real processes, as "once" is per command.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A small red picture for each level, 0 to 6. */
const pictures = await Promise.all(Array.from({ length: 7 }, async (_, level) =>
  (await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: level * 10, g: 0, b: 0 } } }).png().toBuffer()).toString('base64')));
/** Draws its level's picture and says `say` of it. */
const source = `
export const definition = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['assets'],
  inputs: {}, outputs: { image: { kind: 'data', type: 'image' } },
  props: { level: { type: 'float', default: 0 }, say: { type: 'string', default: '' } }
} as const;
export async function execute(context) {
  if (context.props.say) context.warn?.(context.props.say);
  const bytes = Uint8Array.from(atob(${JSON.stringify(pictures)}[context.props.level]), (one) => one.charCodeAt(0));
  context.outputs.image.set(await context.capabilities.assets.write(bytes, { mediaType: 'image/png', suggestedName: 'p.png' }, { signal: context.signal }));
}
`;

const SAID = 'the lights were not drawn';
const NOTICES = [{ node: 'pic', message: SAID }];

function project(say = SAID, level: unknown = { value: 0, expression: '$F' }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-notices-')));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'nodes', 'Pic'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Pic', 'index.ts'), source);
  const file = path.join(root, 'index.cascade');
  fs.writeFileSync(file, JSON.stringify({
    version: '0.2', timeline: { fps: 12, start: 1, end: 6 },
    nodes: [{ id: 'pic', module: 'project.Pic', props: { level, say } }], connections: [],
  }));
  return file;
}

function cascade(...args: string[]) {
  const done = spawnSync(process.execPath, ['--import', 'tsx', path.resolve('src/cli/index.ts'), ...args], {
    encoding: 'utf8', env: { ...process.env, CASCADE_CACHE_MIN_MS: '0', CAIRN_JOB: '' },
  });
  expect(done.status, done.stdout + done.stderr).toBe(0);
  return done;
}
const times = (text: string) => text.split(SAID).length - 1;

describe('notices on the command line', () => {
  it('are in the JSON of a still, also from the cache', () => {
    const file = project(SAID, 3);
    for (const cached of [undefined, true]) {
      const { data, warnings } = JSON.parse(cascade('run', file, '--json').stdout);
      expect(data.notices).toEqual(NOTICES);
      expect(warnings.filter((line: string) => line.includes(SAID))).toEqual([`pic: ${SAID}`]);
      const trace = JSON.parse(fs.readFileSync(path.join(path.dirname(file), data.trace), 'utf8'));
      expect(trace.runs[0].nodes[0].cached).toBe(cached);
    }
  }, 60_000);

  it('are in the JSON of a sequence once across its frames, also from the cache', () => {
    const file = project();
    for (let run = 0; run < 2; run += 1) {
      const { data, warnings } = JSON.parse(cascade('run', file, '--frames', '1-4', '--json').stdout);
      expect(data.frames).toHaveLength(4);
      expect(data.notices).toEqual(NOTICES);
      expect(warnings.filter((line: string) => line.includes(SAID))).toHaveLength(1);
    }
  }, 60_000);

  it('are empty for a graph with nothing to say', () => {
    const { data } = JSON.parse(cascade('run', project(''), '--frames', '1-2', '--json').stdout);
    expect(data.notices).toEqual([]);
  }, 60_000);

  it('are printed once for people, naming the node', () => {
    const { stdout, stderr } = cascade('run', project(), '--frames', '1-4');
    expect(stderr).toContain(`pic: ${SAID}`);
    expect(times(stdout + stderr)).toBe(1);
  }, 60_000);

  it('are printed once for a film drawn by several workers', () => {
    const { stdout, stderr } = cascade('render', project(), '--workers', '3', '--no-video');
    expect(stdout).toContain('on 3 workers');
    expect(stderr).toContain(`pic: ${SAID}`);
    expect(times(stdout + stderr)).toBe(1);
  }, 60_000);

  it('are printed once for a sweep of several cells', () => {
    const file = project(SAID, 3);
    const { stdout, stderr } = cascade('sweep', file, 'pic.level=1,2,3', '--out', path.join(path.dirname(file), 'out'));
    expect(times(stdout + stderr)).toBe(1);
  }, 60_000);

  it("are printed once by parity, whose Studio cook also has Render's own line", () => {
    const file = project();
    fs.writeFileSync(file, JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'circle', module: 'cascade.geo.Circle' }, { id: 'sun', module: 'cascade.scene.Light' },
        { id: 'camera', module: 'cascade.core.Camera' }, { id: 'scene', module: 'cascade.scene.Scene' },
        { id: 'render', module: 'cascade.geo.Render', props: { size: [32, 24] } },
      ],
      connections: [
        [['circle', 0, 'geometry'], ['scene', 0, 'inputs']], [['sun', 0, 'light'], ['scene', 0, 'inputs']],
        [['scene', 0, 'scene'], ['render', 0, 'scene']], [['camera', 0, 'camera'], ['render', 0, 'camera']],
      ],
    }));
    const { stdout, stderr } = cascade('parity', file);
    expect((stdout + stderr).split('\n').filter((line) => /scene's lights/.test(line))).toEqual([expect.stringMatching(/^render: /)]);
  }, 60_000);
});
