/**
 * `ioBound` end to end: eight mock gen.Model nodes that each wait 300 ms, run
 * through the real `cascade run`. With one I/O lane they take about 8 x 300 ms;
 * with eight they overlap and take about 300 ms. Wall times have the same
 * process start-up taken off (a run of the same graph with no latency), and the
 * assertion is a ratio with a wide margin, so a loaded machine does not flake it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NODES = 8;
const LATENCY_MS = 300;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-io-cli-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function graph(file: string, latency: number): string {
  const nodes = Array.from({ length: NODES }, (_, i) => ({
    id: `m${i}`,
    module: 'cascade.gen.Model',
    // Different prompts and a rebuild cache mode: no node answers from another's cached result.
    props: { provider: 'mock', model: 'echo', inputs: { prompt: `cube ${i}` }, cacheMode: 'rebuild', mockLatencyMs: latency },
  }));
  const full = path.join(root, file);
  fs.writeFileSync(full, JSON.stringify({ version: '0.2', nodes, connections: [] }));
  return full;
}

function wall(file: string, lanes: number): number {
  const began = performance.now();
  const run = spawnSync(process.execPath, ['--import', 'tsx', path.resolve('src/cli/index.ts'), 'run', file, '--no-cache'], {
    encoding: 'utf8', env: { ...process.env, CASCADE_IO_LANES: String(lanes) },
  });
  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  return performance.now() - began;
}

describe('ioBound end to end (cascade run, mock model with latency)', () => {
  it('eight 300 ms model calls overlap on eight lanes and queue on one', () => {
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'io-cli', libraries: ['gen'], writes: ['.cascade-cache'] }));
    const instant = graph('instant.cascade', 0);
    const slow = graph('slow.cascade', LATENCY_MS);
    const startup = wall(instant, 1);
    const serial = wall(slow, 1) - startup;
    const overlapped = wall(slow, 8) - startup;
    // One lane: the calls queue, so about NODES x LATENCY_MS. Eight lanes: about one latency.
    expect(serial).toBeGreaterThan(NODES * LATENCY_MS * 0.8);
    expect(overlapped).toBeLessThan(0.5 * serial);
  }, 60_000);
});
