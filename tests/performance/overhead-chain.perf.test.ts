/**
 * Per-node overhead on a libvips-only chain (round 5, "overhead" lane): an 8 MP
 * Image source through ten Blur / Levels nodes, cooked in this process into a
 * fresh project (cold: cache writes and the final PNG save included) and again
 * into the same project (cached). The claim is the
 * wall time of `runGraph` (the trace's own ms ends before the cache writes settle).
 * In-process, loaded 16-core Mac, medians of 3: cold 1063 -> 987 ms, cached
 * 302 -> 25 ms (the cached ceiling is what the old 25 ms cache minimum failed).
 * Ceilings are about 40% above the new medians. As a CLI process the same graph
 * went 2092 -> 1864 ms cold and 307 -> 79 ms cached.
 *
 * Skipped, not failed, when the machine cannot answer: fewer than 4 CPUs, or a
 * one-minute load above 60% of them. Run in `npm run verify -- --perf`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';

const sharp = await import('sharp').then((module) => module.default).catch(() => null);
const cpus = os.cpus().length;
const quiet = () => os.loadavg()[0]! < cpus * 0.6;

const COLD_CEILING_MS = 1400;
const CACHED_CEILING_MS = 100;

const node = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, props });
const wire = (from: string, to: string) => ({ source: { nodeId: from, outputName: 'image' }, target: { nodeId: to, inputName: 'image' } });

async function source(file: string): Promise<void> {
  const w = 3264;
  const h = 2448;
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    px[i] = (x * 255 / w + ((x * y) % 7)) & 255;
    px[i + 1] = (y * 255 / h) & 255;
    px[i + 2] = (x ^ y) & 255;
  }
  await sharp!(px, { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 1 }).toFile(file);
}

function project(sourceFile: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-overhead-perf-'));
  fs.copyFileSync(sourceFile, path.join(root, 'src.png'));
  const nodes = [node('s', 'cascade.image.Image', { file: 'src.png' })];
  const connections: ReturnType<typeof wire>[] = [];
  let prev = 's';
  for (let i = 0; i < 10; i++) {
    const levels = i % 2 === 1 || i === 9;
    nodes.push(levels ? node(`n${i}`, 'cascade.image.Levels', { gamma: i === 9 ? 0.5 : 1.1 }) : node(`n${i}`, 'cascade.image.Blur', { radius: 3 }));
    connections.push(wire(prev, `n${i}`));
    prev = `n${i}`;
  }
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'perf', writes: ['cold', 'hot'] }));
  fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify({ version: '0.2', nodes, connections }));
  return root;
}

/** The run time of one run, from the trace it left. */
async function runMs(root: string, out: string): Promise<number> {
  const log = console.log;
  console.log = () => {};
  const start = performance.now();
  try {
    await runGraph({ file: path.join(root, 'g.cascade'), out: path.join(root, out) });
  } finally {
    console.log = log;
  }
  // The whole of runGraph, not the trace's ms: the trace ends before the cache writes settle.
  return Math.round(performance.now() - start);
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe.skipIf(!sharp || cpus < 4)('headless chain overhead', () => {
  it('cooks the ten-node 8 MP chain under the ceilings, cold and cached (skipped on a loaded machine)', async (context) => {
    if (!quiet()) return context.skip();
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-overhead-src-'));
    const roots: string[] = [];
    try {
      await source(path.join(scratch, 'src.png'));
      const warm = project(path.join(scratch, 'src.png'));
      roots.push(warm);
      await runMs(warm, 'cold'); // load sharp and the node modules once
      const cold: number[] = [];
      const cached: number[] = [];
      for (let i = 0; i < 3; i++) {
        const root = project(path.join(scratch, 'src.png'));
        roots.push(root);
        cold.push(await runMs(root, 'cold'));
        cached.push(await runMs(root, 'hot'));
      }
      if (!quiet()) return context.skip();
      console.info(`overhead chain cook ms cold ${cold} cached ${cached}`);
      expect(median(cold), `cold ms ${cold}`).toBeLessThanOrEqual(COLD_CEILING_MS);
      expect(median(cached), `cached ms ${cached}`).toBeLessThanOrEqual(CACHED_CEILING_MS);
    } finally {
      for (const root of [scratch, ...roots]) fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
