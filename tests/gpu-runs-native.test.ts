import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

// GPU run fusion on a real Dawn adapter, against libvips. Each mode runs in a
// fresh child process (a native crash fails one test, not the runner; a Dawn
// device that dies is retried once in a new process). Skips without an adapter.
//
// Measured on Apple Dawn (28 Nov 2026), then given a little headroom:
//   Levels, Curves, Invert  byte-exact (the u8 kernels' own tables)
//   Blur                    max 2 from libvips (exact for the 3-tap kernels; libvips' rounding is not a function of the tap sum)
//   Composite, all blends   max 2 from libvips
//   10-node 4K chain        max 19, mean 0.85 (Levels stretches the small Blur and Composite errors)
const TOLERANCE = { blur: 2, composite: 2, chainMax: 24, chainMean: 1.2 };

interface Report { skip?: string; ok?: boolean; [key: string]: unknown }

async function child(mode: string, context: { skip(note: string): never }, retries = 1): Promise<Report> {
  let lastFailure = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'tests/fixtures/gpu-runs-child.ts', mode], { timeout: 240_000, maxBuffer: 16 * 1024 * 1024, cwd: fileURLToPath(new URL('..', import.meta.url)) });
      const report = JSON.parse(stdout.trim().split('\n').pop() ?? '{}') as Report;
      if (report.skip) return context.skip(`no Dawn adapter here: ${report.skip}`);
      return report;
    } catch (error) {
      const failure = error as { signal?: string; code?: number | string };
      lastFailure = `Dawn child died (signal ${failure.signal ?? 'none'}, code ${failure.code ?? 'none'}): ${String(error)}`;
    }
  }
  throw new Error(lastFailure);
}

interface Compared { name: string; maxDiff: number; differing: number }
interface Chain { uploads: number; readbacks: number; maxDiff: number; meanDiff: number }

describe('fused GPU runs on a real Dawn adapter', () => {
  it('each op against libvips: lookups exact, blur and every composite blend within tolerance', async (context) => {
    const { results } = (await child('ops', context)) as { results: Compared[] };
    expect(results.length).toBeGreaterThan(30);
    for (const result of results) {
      const limit = result.name.startsWith('blur') ? TOLERANCE.blur : result.name.startsWith('composite') ? TOLERANCE.composite : 0;
      expect(result.maxDiff, `${result.name} differs from libvips by ${result.maxDiff}`).toBeLessThanOrEqual(limit);
    }
  }, 260_000);

  it('a 4K ten-node chain: one readback, 1 + layers uploads, close to libvips, the same twice', async (context) => {
    const { runs, layers } = (await child('chain', context)) as { runs: Chain[]; layers: number };
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run.readbacks).toBe(1);
      expect(run.uploads).toBe(1 + layers);
      expect(run.maxDiff).toBeLessThanOrEqual(TOLERANCE.chainMax);
      expect(run.meanDiff).toBeLessThanOrEqual(TOLERANCE.chainMean);
    }
    expect(runs[1]).toEqual(runs[0]);
  }, 260_000);

  it('benchmarks the chain against libvips in a fresh process', async (context) => {
    const bench = (await child('bench', context)) as { gpuMs: number; libvipsMs: number };
    expect(Number.isFinite(bench.gpuMs)).toBe(true);
    expect(Number.isFinite(bench.libvipsMs)).toBe(true);
    console.info(`4K 10-node chain, median of 7: GPU run ${bench.gpuMs.toFixed(1)} ms, libvips ${bench.libvipsMs.toFixed(1)} ms`);
  }, 260_000);
});
