/**
 * Noise on worker threads: the COOK (the trace's `ms`) of one 8 MP Noise and of
 * the review's 8-branch graph (Noise, Blur, Vignette x 8), in this process.
 * Round 5 measured, on a loaded 16-core Mac: one node 1306 ms before, about 150 ms
 * after (730 ms on the calling thread, the faster kernel alone); the 8-branch
 * graph cook 13.1 s before, 2.65 s after. Budgets leave room for a busier machine:
 * one node under 500 ms, the graph under 6 s and at most 0.6 of the same graph
 * cooked with the kernel on the calling thread (CASCADE_KERNEL_WORKERS=0).
 *
 * Skipped, not failed, with fewer than 4 CPUs, a one-minute load above 60% of
 * them, or no built CLI (`npm run build:cli`: the worker files sit beside
 * dist/cli/index.js, which these runs spawn). Run in `npm run verify -- --perf`.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cpus = os.cpus().length;
const quiet = () => os.loadavg()[0]! < cpus * 0.6;
const cli = path.resolve(__dirname, '../../dist/cli/index.js');
const built = fs.existsSync(cli) && fs.existsSync(path.resolve(__dirname, '../../dist/cli/kernelWorker.js'));

const node = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, props });
const wire = (from: string, to: string) => ({ source: { nodeId: from, outputName: 'image' }, target: { nodeId: to, inputName: 'image' } });

function project(branches: number, chain: boolean): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-noise-perf-'));
  const nodes: ReturnType<typeof node>[] = [];
  const connections: ReturnType<typeof wire>[] = [];
  for (let b = 0; b < branches; b++) {
    nodes.push(node(`n${b}`, 'cascade.image.Noise', { seed: b, resolution: [3264, 2448], iterations: 6 }));
    if (chain) {
      nodes.push(node(`b${b}`, 'cascade.image.Blur', { radius: 8, method: 'gaussian' }), node(`v${b}`, 'cascade.image.Vignette'));
      connections.push(wire(`n${b}`, `b${b}`), wire(`b${b}`, `v${b}`));
    }
  }
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'perf', writes: ['out'] }));
  fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify({ version: '0.2', nodes, connections }));
  return root;
}

/** One `cascade run` of the built CLI (the worker files are compiled JS beside it), and its cook time from the trace. */
async function cookMs(root: string, env: Record<string, string>, out: string): Promise<number> {
  const before = new Set(fs.existsSync(path.join(root, '.cascade/runs')) ? fs.readdirSync(path.join(root, '.cascade/runs')) : []);
  const run = spawnSync(process.execPath, [cli, 'run', 'g.cascade', '--out', out], {
    cwd: root,
    env: { ...process.env, CASCADE_NO_CACHE: '1', ...env },
    encoding: 'utf8',
    timeout: 150_000,
  });
  if (run.status !== 0) throw new Error(`cascade run failed: ${run.stderr.slice(0, 400)}`);
  const trace = fs.readdirSync(path.join(root, '.cascade/runs')).find((name) => !before.has(name))!;
  return JSON.parse(fs.readFileSync(path.join(root, '.cascade/runs', trace), 'utf8')).runs[0].ms as number;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe.skipIf(cpus < 4 || !built)('Noise on worker threads', () => {
  it('cooks one 8 MP node in under 500 ms (skipped on a loaded machine)', async (context) => {
    if (!quiet()) return context.skip();
    const root = project(1, false);
    try {
      await cookMs(root, {}, 'warm'); // start the workers and load the module once
      const runs: number[] = [];
      for (let i = 0; i < 3; i++) runs.push(await cookMs(root, {}, `r${i}`));
      if (!quiet()) return context.skip();
      expect(median(runs), `cook ms ${runs}`).toBeLessThan(500);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('cooks the 8-branch graph in under 6 s, at most 0.6 of the in-thread time (skipped on a loaded machine)', async (context) => {
    if (!quiet()) return context.skip();
    const root = project(8, true);
    try {
      await cookMs(root, {}, 'warm');
      const workers: number[] = [];
      const inThread: number[] = [];
      for (let i = 0; i < 3; i++) {
        inThread.push(await cookMs(root, { CASCADE_KERNEL_WORKERS: '0' }, `t${i}`));
        workers.push(await cookMs(root, {}, `w${i}`));
      }
      if (!quiet()) return context.skip();
      expect(median(workers), `cook ms workers ${workers}`).toBeLessThan(6000);
      expect(median(workers) / median(inThread), `cook ms in thread ${inThread} workers ${workers}`).toBeLessThanOrEqual(0.6);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
