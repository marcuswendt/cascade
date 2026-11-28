/**
 * `cascade sweep` cooks its cells in one runtime: a sweep on the last node of a
 * chain cooks the upstream once and the target once per cell.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { parseSweepArgs, runSweep } from '@/cli/sweep';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const slow = (log: string) => `
import fs from 'node:fs';
export const definition = {
  apiVersion: 1, runsOn: 'portable', capabilities: [],
  inputs: { image: { kind: 'data', type: 'any', default: null } },
  outputs: { out: { kind: 'data', type: 'any' } },
  props: { n: { type: 'float', default: 1 }, file: { type: 'string', default: '' } }
};
export async function execute(context) {
  fs.appendFileSync(${JSON.stringify(log)}, context.nodeId + '\\n');
  const out = { n: context.props.n, upstream: context.inputs.image ?? null };
  if (context.props.file) out.path = context.props.file;
  context.outputs.out.set(out);
}
`;

describe('sweep session', () => {
  it('cooks the upstream once and the target once per cell', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sweep-cells-')));
    roots.push(root);
    const log = path.join(root, 'calls.log');
    fs.writeFileSync(log, '');
    fs.mkdirSync(path.join(root, 'nodes', 'Slow'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', 'Slow', 'index.ts'), slow(log));
    await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ff0000' } }).png().toFile(path.join(root, 'a.png'));
    const file = path.join(root, 'g.cascade');
    fs.writeFileSync(file, JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'a', module: 'project.Slow' },
        { id: 'b', module: 'project.Slow' },
        { id: 'c', module: 'project.Slow', props: { file: 'a.png' } },
      ],
      connections: [[['a', 0, 'out'], ['b', 0, 'image']], [['b', 0, 'out'], ['c', 0, 'image']]],
    }));

    const result = await runSweep(parseSweepArgs([file, 'c.n=1,2,3', '--out', path.join(root, 'out'), '--cell', '40']));
    expect(result.cells.map((cell) => cell.error)).toEqual([undefined, undefined, undefined]);
    const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    expect(calls.filter((id) => id === 'a')).toHaveLength(1);
    expect(calls.filter((id) => id === 'b')).toHaveLength(1);
    expect(calls.filter((id) => id === 'c')).toHaveLength(3);
  }, 60_000);
});
