/**
 * The band-kernel pool (packages/runtime/src/kernels/pool.ts): band splitting,
 * sizing, the in-thread path, and, against the built runtime (the worker file
 * is compiled JS: `npm run build:packages`), real workers: identical bytes at
 * any worker count, errors that surface, a crashed worker, a process that
 * exits without a shutdown call.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bandKernel, kernelWorkerCount, runBandKernel, splitBands } from '../packages/runtime/src/kernels/pool';
import type { BandTask } from '../packages/runtime/src/kernels/types';

const fixtures = path.resolve(__dirname, 'fixtures/kernels');
const kernelFile = path.join(fixtures, 'testKernels.mjs');
const kernelUrl = pathToFileURL(kernelFile);
const builtPool = path.resolve(__dirname, '../packages/runtime/dist/kernels/pool.js');
const built = fs.existsSync(builtPool) && fs.existsSync(path.resolve(__dirname, '../packages/runtime/dist/kernels/kernelWorker.js'));
const testKernels = await import(pathToFileURL(kernelFile).href);

describe('splitBands', () => {
  it('covers every row once, in order, with sizes at most one apart', () => {
    for (const height of [1, 2, 3, 7, 8, 9, 100, 2447, 2448]) {
      for (const parts of [1, 2, 3, 5, 8, 16]) {
        const bands = splitBands(height, parts);
        expect(bands[0]![0]).toBe(0);
        expect(bands[bands.length - 1]![1]).toBe(height);
        bands.forEach(([start, end], index) => {
          expect(end).toBeGreaterThan(start);
          if (index > 0) expect(start).toBe(bands[index - 1]![1]);
        });
        const sizes = bands.map(([start, end]) => end - start);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect(bands.length).toBe(Math.min(parts, height));
      }
    }
  });

  it('gives the early bands the spare rows at an odd height', () => {
    expect(splitBands(7, 3)).toEqual([[0, 3], [3, 5], [5, 7]]);
    expect(splitBands(3, 8)).toEqual([[0, 1], [1, 2], [2, 3]]);
  });
});

describe('kernelWorkerCount', () => {
  it('prefers CASCADE_KERNEL_WORKERS, then the CPU lanes, then min(8, cpus - 1)', () => {
    expect(kernelWorkerCount({ CASCADE_KERNEL_WORKERS: '3', CASCADE_CPU_LANES: '5' }, 16)).toBe(3);
    expect(kernelWorkerCount({ CASCADE_KERNEL_WORKERS: '0', CASCADE_CPU_LANES: '5' }, 16)).toBe(0);
    expect(kernelWorkerCount({ CASCADE_CPU_LANES: '5' }, 16)).toBe(5);
    expect(kernelWorkerCount({}, 16)).toBe(8);
    expect(kernelWorkerCount({}, 4)).toBe(3);
    expect(kernelWorkerCount({}, 1)).toBe(1);
    expect(kernelWorkerCount({ CASCADE_CPU_LANES: 'x' }, 4)).toBe(3);
  });
});

const stamp = (tag: number) => bandKernel<{ tag: number }>(kernelUrl, 'stamp', testKernels.stamp as (task: BandTask<{ tag: number }>) => { data: Uint8ClampedArray });

describe('runBandKernel in thread', () => {
  it('returns the whole image from one call', async () => {
    const data = await runBandKernel({ kernel: stamp(0), props: { tag: 9 }, width: 5, height: 3, minPixels: Infinity });
    expect(data.length).toBe(5 * 3 * 4);
    expect(Array.from(data.slice(0, 4))).toEqual([9, 0, 0, 255]);
  });

  it('rejects with the kernel error, and when the signal is already aborted', async () => {
    const boom = bandKernel(undefined, 'boom', testKernels.boom as never);
    await expect(runBandKernel({ kernel: boom, props: {}, width: 4, height: 4 })).rejects.toThrow('kernel exploded');
    await expect(runBandKernel({ kernel: stamp(0), props: { tag: 0 }, width: 4, height: 4, signal: { aborted: true, reason: new Error('stopped') } })).rejects.toThrow('stopped');
  });
});

describe.skipIf(!built)('runBandKernel on workers', async () => {
  const pool = built ? await import(pathToFileURL(builtPool).href) : null;
  const saved = { workers: process.env.CASCADE_KERNEL_WORKERS, lanes: process.env.CASCADE_CPU_LANES };
  afterEach(async () => {
    if (saved.workers === undefined) delete process.env.CASCADE_KERNEL_WORKERS;
    else process.env.CASCADE_KERNEL_WORKERS = saved.workers;
    if (saved.lanes === undefined) delete process.env.CASCADE_CPU_LANES;
    else process.env.CASCADE_CPU_LANES = saved.lanes;
    await pool.shutdownKernelPool();
  });
  const inWorkers = (count: string, kernel: ReturnType<typeof stamp>, width: number, height: number) => {
    process.env.CASCADE_KERNEL_WORKERS = count;
    return pool.runBandKernel({ kernel, props: { tag: 4 }, width, height, minPixels: 0 }) as Promise<Uint8ClampedArray>;
  };

  it('gives the same bytes on 0, 2, 3 and 8 workers, at odd and tiny heights', async () => {
    for (const [width, height] of [[37, 23], [64, 1], [5, 3], [100, 101]] as const) {
      const reference = await runBandKernel({ kernel: stamp(4), props: { tag: 4 }, width, height, minPixels: Infinity });
      for (const count of ['0', '2', '3', '8']) {
        const data = await inWorkers(count, stamp(4), width, height);
        expect(Buffer.from(data).equals(Buffer.from(reference)), `${width}x${height} on ${count}`).toBe(true);
      }
    }
  });

  it('takes many jobs at once without mixing their rows up', async () => {
    process.env.CASCADE_KERNEL_WORKERS = '3';
    const jobs = Array.from({ length: 6 }, (_, tag) => pool.runBandKernel({ kernel: stamp(tag), props: { tag }, width: 40, height: 33, minPixels: 0 }) as Promise<Uint8ClampedArray>);
    const images = await Promise.all(jobs);
    images.forEach((data, tag) => expect(data[0]).toBe(tag & 255));
    images.forEach((data, tag) => expect(data[(32 * 40 + 39) * 4]).toBe((32 * 7 + tag) & 255));
  });

  it('surfaces a kernel error as an error with its message, and the pool keeps working', async () => {
    const boom = bandKernel(kernelUrl, 'boom', testKernels.boom as never);
    await expect(inWorkers('2', boom as never, 30, 30)).rejects.toThrow('kernel exploded');
    const data = await inWorkers('2', stamp(4), 30, 30);
    expect(data.length).toBe(30 * 30 * 4);
  });

  it('rejects when a worker dies, and starts another for the next job', async () => {
    const crash = bandKernel(kernelUrl, 'crash', testKernels.crash as never);
    await expect(inWorkers('2', crash as never, 30, 30)).rejects.toThrow(/exited|exit/);
    const data = await inWorkers('2', stamp(4), 30, 30);
    expect(data.length).toBe(30 * 30 * 4);
  });

  it('rejects a queued band whose signal aborted, and a kernel that is not exported', async () => {
    process.env.CASCADE_KERNEL_WORKERS = '2';
    const missing = bandKernel(kernelUrl, 'nothere', testKernels.stamp as never);
    await expect(pool.runBandKernel({ kernel: missing, props: {}, width: 20, height: 20, minPixels: 0 })).rejects.toThrow('nothere');
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(pool.runBandKernel({ kernel: stamp(1), props: { tag: 1 }, width: 20, height: 20, minPixels: 0, signal: controller.signal })).rejects.toThrow('cancelled');
  });

  it('lets a process exit with the pool still up (no hang, no shutdown call)', () => {
    const run = spawnSync(process.execPath, [path.join(fixtures, 'exit-without-shutdown.mjs'), builtPool, kernelFile], {
      env: { ...process.env, CASCADE_KERNEL_WORKERS: '4' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`bytes ${64 * 64 * 4}`);
  });
});
