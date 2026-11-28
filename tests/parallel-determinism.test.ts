/**
 * Hash golden for parallel nodes: an 8-branch graph (pure-JS Noise and
 * libvips Resize/Blur/Levels/Composite) saves byte-identical outputs with one
 * CPU lane and with eight. Small frames, so it runs in the normal suite; the
 * timing claim is tests/performance/parallel-branches.perf.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const sharp = await import('sharp').then((module) => module.default).catch(() => null);
const node = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, props });
const wire = (from: string, to: string, input = 'image') => ({ source: { nodeId: from, outputName: 'image' }, target: { nodeId: to, inputName: input } });

async function project(): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-par-det-'));
  roots.push(root);
  const nodes: ReturnType<typeof node>[] = [];
  const connections: ReturnType<typeof wire>[] = [];
  for (let b = 0; b < 4; b++) {
    nodes.push(node(`n${b}`, 'cascade.image.Noise', { seed: b, resolution: [192, 160], iterations: 3 }), node(`nb${b}`, 'cascade.image.Blur', { radius: 4, method: 'gaussian' }), node(`nv${b}`, 'cascade.image.Vignette'));
    connections.push(wire(`n${b}`, `nb${b}`), wire(`nb${b}`, `nv${b}`));
    await sharp!({ create: { width: 320, height: 240, channels: 3, background: { r: 30 * b, g: 90, b: 200 } } }).png().toFile(path.join(root, `src${b}.png`));
    nodes.push(node(`s${b}`, 'cascade.image.Image', { file: `src${b}.png` }), node(`r${b}`, 'cascade.image.Resize', { scale: 1.25 }), node(`b${b}`, 'cascade.image.Blur', { radius: 5, method: 'gaussian' }), node(`l${b}`, 'cascade.image.Levels'), node(`c${b}`, 'cascade.image.Composite'));
    connections.push(wire(`s${b}`, `r${b}`), wire(`r${b}`, `b${b}`), wire(`b${b}`, `l${b}`), wire(`l${b}`, `c${b}`, 'image1'), wire(`r${b}`, `c${b}`, 'image2'));
  }
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'det', writes: ['out'] }));
  fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify({ version: '0.2', nodes, connections }));
  return root;
}

async function render(root: string, lanes: string, out: string): Promise<Record<string, string>> {
  const saved = process.env.CASCADE_CPU_LANES;
  const savedCache = process.env.CASCADE_NO_CACHE;
  process.env.CASCADE_CPU_LANES = lanes;
  process.env.CASCADE_NO_CACHE = '1'; // the second render must cook, not read the first's cache
  vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await runGraph({ file: path.join(root, 'g.cascade'), out });
  } finally {
    if (saved === undefined) delete process.env.CASCADE_CPU_LANES;
    else process.env.CASCADE_CPU_LANES = saved;
    if (savedCache === undefined) delete process.env.CASCADE_NO_CACHE;
    else process.env.CASCADE_NO_CACHE = savedCache;
  }
  const hashes: Record<string, string> = {};
  for (const name of fs.readdirSync(path.join(root, out)).sort())
    hashes[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, out, name))).digest('hex');
  return hashes;
}

describe.skipIf(!sharp)('parallel nodes', () => {
  it('save the same bytes on 1 CPU lane and on 8', async () => {
    const root = await project();
    const serial = await render(root, '1', 'serial');
    const parallel = await render(root, '8', 'parallel');
    expect(Object.keys(serial)).toHaveLength(8);
    expect(parallel).toEqual(serial);
  }, 120_000);
});
