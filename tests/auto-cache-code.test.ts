/**
 * The automatic cache keys a project node on its compiled bundle: what it
 * imports and what sits beside `execute` in its file, not `execute`'s own text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';

const roots: string[] = [];
beforeEach(() => vi.stubEnv('CASCADE_CACHE_MIN_MS', '0'));
beforeEach(() => vi.stubEnv('CASCADE_NO_CACHE', ''));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(runsOn: 'portable' | 'server') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-auto-code-'));
  roots.push(root);
  const log = path.join(root, 'calls.log');
  const node = path.join(root, 'nodes', 'Ripple', 'index.ts');
  const lib = path.join(root, 'lib', 'ripple.ts');
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.mkdirSync(path.dirname(lib), { recursive: true });
  fs.writeFileSync(log, '');
  fs.writeFileSync(lib, 'export const lift = (x: number) => x + 1;\n');
  fs.writeFileSync(node, `
import fs from 'node:fs';
import { lift } from '../../lib/ripple';
const GAIN = 2;
export const definition = {
  apiVersion: 1, runsOn: '${runsOn}', capabilities: [],
  inputs: {},
  outputs: { out: { kind: 'data', type: 'any' } },
};
export async function execute(context) {
  const out = lift(3) * GAIN;
  fs.appendFileSync(${JSON.stringify(log)}, out + '\\n');
  context.outputs.out.set(out);
}
`);
  const file = path.join(root, 'g.cascade');
  fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes: [{ id: 'a', module: 'project.Ripple' }], connections: [] }));
  const edit = (target: string, from: string, to: string) => fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace(from, to));
  const run = async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await runGraph({ file, json: true });
  };
  /** The value of every cook, in order: a cache hit adds nothing. */
  const cooks = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { node, lib, edit, run, cooks };
}

describe.each(['portable', 'server'] as const)('automatic cache key, %s node', (runsOn) => {
  it('hits while nothing changes, and across edits that leave the compiled code alone', async () => {
    const { node, edit, run, cooks } = project(runsOn);
    await run();
    await run();
    edit(node, 'const GAIN = 2;', '// how far it lifts\nconst GAIN = 2;');
    await run();
    expect(cooks()).toEqual(['8']);
  }, 60_000);

  it('misses when an imported file changes', async () => {
    const { lib, edit, run, cooks } = project(runsOn);
    await run();
    edit(lib, 'x + 1', 'x + 2');
    await run();
    expect(cooks()).toEqual(['8', '10']);
  }, 60_000);

  it('misses when a constant beside execute changes', async () => {
    const { node, edit, run, cooks } = project(runsOn);
    await run();
    edit(node, 'GAIN = 2', 'GAIN = 3');
    await run();
    expect(cooks()).toEqual(['8', '12']);
  }, 60_000);
});

it('misses when a server node\'s own execute changes', async () => {
  const { node, edit, run, cooks } = project('server');
  await run();
  edit(node, 'lift(3)', 'lift(4)');
  await run();
  expect(cooks()).toEqual(['8', '10']);
}, 60_000);
