/**
 * `<node>.partial` through real runs of the CLI: a sequence that is stopped or
 * fails keeps its mark, one that completes clears it, in one process and
 * across `cascade render` workers.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderGraph } from '@/cli/render';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const cli = ['--import', 'tsx', path.resolve('src/cli/index.ts')];

/** A small grey frame; at frame 3 it hangs or throws when told to. */
const source = `
export const definition = {
  apiVersion: 1,
  runsOn: 'server',
  capabilities: ['assets'],
  inputs: {},
  outputs: { image: { kind: 'data', type: 'image' } },
  props: { level: { type: 'float', default: 0 }, third: { type: 'string', default: '' } }
} as const;
export async function execute(context) {
  if (context.props.level === 3 && context.props.third === 'hang') await new Promise((resolve) => setTimeout(resolve, 60000));
  if (context.props.level === 3 && context.props.third === 'throw') throw new Error('frame three broke');
  const bytes = new Uint8Array(11 + 48).fill(context.props.level * 10);
  bytes.set(new TextEncoder().encode('P6\\n4 4\\n255\\n'));
  context.outputs.image.set(await context.capabilities.assets.write(bytes, { mediaType: 'image/x-portable-pixmap', suggestedName: 'ramp.ppm' }, { signal: context.signal }));
}
`;

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-mark-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'nodes', 'Ramp'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Ramp', 'index.ts'), source);
  const file = path.join(root, 'index.cascade');
  return {
    file,
    marker: path.join(root, 'renders', 'ramp.partial'),
    frame: (frame: number) => path.join(root, 'renders', `ramp.000${frame}.ppm`),
    third(what: '' | 'hang' | 'throw') {
      fs.writeFileSync(file, JSON.stringify({
        version: '0.2',
        timeline: { fps: 12, start: 1, end: 4 },
        nodes: [{ id: 'ramp', module: 'project.Ramp', props: { level: { value: 0, expression: '$F' }, third: what } }],
        connections: [],
      }));
    },
  };
}

function run(file: string) {
  const child = spawn(process.execPath, [...cli, 'run', file, '--frames', '1-4'], { stdio: 'ignore' });
  return { child, ended: new Promise<number | null>((resolve) => child.once('exit', resolve)) };
}

describe('the mark of an unfinished sequence', () => {
  it('stays when the run is stopped, and goes when a run completes', async () => {
    const at = project();
    at.third('hang');
    const { child, ended } = run(at.file);
    while (!fs.existsSync(at.frame(2)) && child.exitCode === null) await new Promise((resolve) => setTimeout(resolve, 20));
    child.kill('SIGINT');
    await ended;
    expect(fs.existsSync(at.frame(3))).toBe(false);
    expect(JSON.parse(fs.readFileSync(at.marker, 'utf8'))).toEqual({ start: 1, end: 4, step: 1 });

    at.third('');
    expect(await run(at.file).ended).toBe(0);
    expect(fs.existsSync(at.frame(4))).toBe(true);
    expect(fs.existsSync(at.marker)).toBe(false);
  }, 60_000);

  it('stays when a frame fails, in one process and across workers, and goes when the render completes', async () => {
    const at = project();
    at.third('throw');
    expect(await run(at.file).ended).toBe(1);
    expect(fs.existsSync(at.marker)).toBe(true);
    fs.rmSync(at.marker);

    const render = () => renderGraph({ file: at.file, workers: 2, video: false, log: () => {}, workerEntry: { script: cli[2]!, execArgv: cli.slice(0, 2) } });
    await expect(render()).rejects.toThrow(/frame three broke/);
    expect(JSON.parse(fs.readFileSync(at.marker, 'utf8'))).toEqual({ start: 1, end: 4, step: 1 });

    at.third('');
    await render();
    expect(fs.existsSync(at.marker)).toBe(false);
  }, 60_000);
});
