/**
 * Parallel nodes on a libvips-only graph: eight independent 8 MP branches
 * (Image, Resize, Blur, Levels, Blur, Composite) cooked on 1 CPU lane and on
 * the default lanes, in this process, a moment apart. The claim is the COOK
 * (the trace's `ms`, run:start to run:complete), not the process wall: saving
 * outputs is another lane's. Asserted as a ratio, parallel at most 0.85 of
 * serial, medians of 3 (measured about 0.7 to 0.8 on an idle 16-core Mac;
 * 1586 to 1211 ms on the bench graph, round 5).
 *
 * Skipped, not failed, when the machine cannot answer: fewer than 4 CPUs, or a
 * one-minute load above 60% of them (another session's bench would make the
 * serial run as slow as the parallel one). Run in `npm run verify -- --perf`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';

const sharp = await import('sharp').then((module) => module.default).catch(() => null);
const cpus = os.cpus().length;
const quiet = () => os.loadavg()[0]! < cpus * 0.6;

const node = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, props });
const wire = (from: string, to: string, input = 'image') => ({ source: { nodeId: from, outputName: 'image' }, target: { nodeId: to, inputName: input } });

async function project(): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-par-perf-'));
  const nodes: ReturnType<typeof node>[] = [];
  const connections: ReturnType<typeof wire>[] = [];
  for (let b = 0; b < 8; b++) {
    await sharp!({ create: { width: 3264, height: 2448, channels: 3, background: { r: 20 * b, g: 90, b: 200 - 10 * b } } })
      .composite([{ input: Buffer.from(`<svg width="3264" height="2448"><circle cx="${400 * b + 200}" cy="1200" r="900" fill="#e33"/></svg>`) }])
      .png({ compressionLevel: 1 }).toFile(path.join(root, `src${b}.png`));
    nodes.push(node(`s${b}`, 'cascade.image.Image', { file: `src${b}.png` }), node(`r${b}`, 'cascade.image.Resize', { scale: 1.05 }), node(`b${b}`, 'cascade.image.Blur', { radius: 12, method: 'gaussian' }), node(`l${b}`, 'cascade.image.Levels'), node(`d${b}`, 'cascade.image.Blur', { radius: 6, method: 'gaussian' }), node(`c${b}`, 'cascade.image.Composite'));
    connections.push(wire(`s${b}`, `r${b}`), wire(`r${b}`, `b${b}`), wire(`b${b}`, `l${b}`), wire(`l${b}`, `d${b}`), wire(`d${b}`, `c${b}`, 'image1'), wire(`r${b}`, `c${b}`, 'image2'));
  }
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'perf', writes: ['out'] }));
  fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify({ version: '0.2', nodes, connections }));
  return root;
}

/** The cook time of one run, from the trace it left. */
async function cookMs(root: string, lanes: string, out: string): Promise<number> {
  const saved = process.env.CASCADE_CPU_LANES;
  const savedCache = process.env.CASCADE_NO_CACHE;
  process.env.CASCADE_CPU_LANES = lanes;
  process.env.CASCADE_NO_CACHE = '1'; // a second run of the same graph would be all cache hits
  const log = console.log;
  console.log = () => {};
  const before = new Set(fs.existsSync(path.join(root, '.cascade/runs')) ? fs.readdirSync(path.join(root, '.cascade/runs')) : []);
  try {
    await runGraph({ file: path.join(root, 'g.cascade'), out });
  } finally {
    console.log = log;
    if (saved === undefined) delete process.env.CASCADE_CPU_LANES;
    else process.env.CASCADE_CPU_LANES = saved;
    if (savedCache === undefined) delete process.env.CASCADE_NO_CACHE;
    else process.env.CASCADE_NO_CACHE = savedCache;
  }
  const trace = fs.readdirSync(path.join(root, '.cascade/runs')).find((name) => !before.has(name))!;
  return JSON.parse(fs.readFileSync(path.join(root, '.cascade/runs', trace), 'utf8')).runs[0].ms as number;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe.skipIf(!sharp || cpus < 4)('parallel libvips branches', () => {
  it('cook in at most 0.85 of the serial time (skipped on a loaded machine)', async (context) => {
    if (!quiet()) return context.skip();
    const root = await project();
    try {
      await cookMs(root, '1', 'warm'); // load sharp and the node modules once
      const serial: number[] = [];
      const parallel: number[] = [];
      for (let i = 0; i < 3; i++) {
        serial.push(await cookMs(root, '1', `s${i}`));
        parallel.push(await cookMs(root, String(Math.min(8, cpus - 1)), `p${i}`));
      }
      // The machine changed under the run: the comparison means nothing.
      if (!quiet()) return context.skip();
      expect(median(parallel) / median(serial), `cook ms serial ${serial} parallel ${parallel}`).toBeLessThanOrEqual(0.85);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
