/**
 * The headless cache and save path (round 5, lane "cache"):
 *  - a cache-hit output is the same file as a computed one (it was 4x larger),
 *  - --no-cache neither reads nor writes the per-node cache beside the graph,
 *  - outputs saved in parallel are the same bytes as outputs saved one at a time,
 *  - the stored cache entry stays at the fast intermediate size.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';
import { listCache } from '@/cli/locks/graphCache';
import { runBounded } from '@/cli/imageOutputs';
import { encodeStats, isFastEncodedPng } from '@/cli/headlessIo';

const roots: string[] = [];
const saved = { min: process.env.CASCADE_CACHE_MIN_MS, off: process.env.CASCADE_NO_CACHE };
beforeEach(() => {
  process.env.CASCADE_CACHE_MIN_MS = '0';
  delete process.env.CASCADE_NO_CACHE;
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of [['CASCADE_CACHE_MIN_MS', saved.min], ['CASCADE_NO_CACHE', saved.off]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** Branches of Noise -> Blur, each with its own seed; one output per branch. */
function branches(count: number, size = 192) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-cache-save-')));
  roots.push(root);
  const nodes: unknown[] = [];
  const connections: unknown[] = [];
  for (let b = 0; b < count; b++) {
    nodes.push({ id: `n${b}`, module: 'cascade.image.Noise', props: { seed: b + 1, resolution: [size, size], iterations: 4 } });
    nodes.push({ id: `b${b}`, module: 'cascade.image.Blur', props: { radius: 3 } });
    connections.push([[`n${b}`, 0, 'image'], [`b${b}`, 0, 'image']]);
  }
  const file = path.join(root, 'g.cascade');
  fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes, connections }));
  return { root, file };
}

const run = async (file: string, out: string, nodes?: string[]) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await runGraph({ file, json: true, out, ...(nodes ? { nodes } : {}) });
};

const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('cache-hit output', () => {
  it('is byte-identical to the computed output, and the stored entry stays the fast intermediate', async () => {
    const { root, file } = branches(1);
    await run(file, path.join(root, 'computed'));
    const entries = await listCache(file);
    expect(entries.length).toBeGreaterThan(0);
    await run(file, path.join(root, 'hit'));
    const computed = path.join(root, 'computed', 'b0.png');
    const hit = path.join(root, 'hit', 'b0.png');
    expect(fs.statSync(hit).size).toBe(fs.statSync(computed).size);
    expect(sha(hit)).toBe(sha(computed));
    // The cache keeps level-1 files (cheap to write); only the saved output is re-encoded.
    const filesDir = path.join(entries.find((entry) => entry.node === 'b0')!.path, 'files');
    const stored = fs.readdirSync(filesDir).filter((name) => !name.endsWith('.final-l6a.png'));
    expect(stored.length).toBe(1);
    expect(await isFastEncodedPng(path.join(filesDir, stored[0]!))).toBe(true);
    expect(await isFastEncodedPng(hit)).toBe(false);
  });

  it('a second hit copies the kept final file and encodes nothing', async () => {
    const { root, file } = branches(2);
    await run(file, path.join(root, 'computed'));
    const start = encodeStats.final;
    await run(file, path.join(root, 'hit1'));
    await run(file, path.join(root, 'hit2'));
    // The computed save kept its final file beside the entry: no hit encodes.
    expect(encodeStats.final).toBe(start);
    const before = encodeStats.final;
    for (const name of ['b0.png', 'b1.png']) {
      expect(sha(path.join(root, 'hit2', name))).toBe(sha(path.join(root, 'computed', name)));
    }
    // An old cache (no kept file) is re-encoded once, then kept.
    for (const entry of await listCache(file)) {
      const filesDir = path.join(entry.path, 'files');
      for (const name of fs.existsSync(filesDir) ? fs.readdirSync(filesDir) : []) if (name.endsWith('.final-l6a.png')) fs.rmSync(path.join(filesDir, name));
    }
    await run(file, path.join(root, 'hit3'));
    expect(encodeStats.final).toBeGreaterThan(before);
    const settled = encodeStats.final;
    await run(file, path.join(root, 'hit4'));
    expect(encodeStats.final).toBe(settled);
    expect(sha(path.join(root, 'hit4', 'b0.png'))).toBe(sha(path.join(root, 'computed', 'b0.png')));
  });
});

describe('--no-cache', () => {
  it('writes no per-node cache entry and creates no <graph>.cache folder', async () => {
    const { root, file } = branches(1);
    process.env.CASCADE_NO_CACHE = '1';
    await run(file, path.join(root, 'out'));
    await run(file, path.join(root, 'out2'));
    expect(await listCache(file)).toHaveLength(0);
    expect(fs.readdirSync(root).filter((name) => name.endsWith('.cache'))).toEqual([]);
    // The run's working images sit in .cascade-cache (a different cache, by design); the saved output is whole.
    expect(fs.existsSync(path.join(root, 'out', 'b0.png'))).toBe(true);
  });
});

describe('parallel saves', () => {
  it('give the same bytes as saving each output alone', async () => {
    const { root, file } = branches(6);
    process.env.CASCADE_NO_CACHE = '1';
    await run(file, path.join(root, 'all'));
    const files = fs.readdirSync(path.join(root, 'all')).sort();
    expect(files).toHaveLength(6);
    for (let b = 0; b < 6; b++) {
      await run(file, path.join(root, `one${b}`), [`b${b}`]);
      expect(sha(path.join(root, 'all', `b${b}.png`))).toBe(sha(path.join(root, `one${b}`, `b${b}.png`)));
    }
  });

  it('runBounded keeps to its lanes, finishes every job and throws the first failure', async () => {
    let live = 0;
    let peak = 0;
    const done: number[] = [];
    const job = (n: number) => async () => {
      live++; peak = Math.max(peak, live);
      await new Promise((resolve) => setTimeout(resolve, 5));
      live--; done.push(n);
    };
    await runBounded(Array.from({ length: 9 }, (_, n) => job(n)), 3);
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    await expect(runBounded([job(0), async () => { throw new Error('boom'); }, job(2)], 2)).rejects.toThrow('boom');
  });
});
