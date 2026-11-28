/**
 * Headless node concurrency (round 5): independent nodes cook on CPU lanes
 * (`CASCADE_CPU_LANES`, default min(8, cpus - 1)), apart from the Python lane
 * count and the `ioBound` lanes. Lane limits with fake async nodes, a failing
 * branch settling the others, and the byte-identity of saved outputs whether
 * or not an intermediate was still resident.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntime } from '../packages/runtime/src/runtime';
import { createNodeRuntimeHost } from '../packages/runtime/src/node';
import type { DefinitionNodeRegistration, RuntimeEvent } from '../packages/runtime/src/types';
import { copyImageFile, installProjectIo, residentImages, settleProjectImages } from '@/cli/headlessIo';
import { createLimiter, cpuLaneLimit } from '@/cli/projectStages';
import { ProjectRoot } from '../server/src/project.js';

const SLOW_MS = 120;

function fake(moduleId: string, options: { io?: boolean; fail?: boolean; ms?: number } = {}): DefinitionNodeRegistration {
  return {
    kind: 'definition-v1',
    moduleId,
    definition: {
      apiVersion: 1,
      runsOn: 'portable',
      ...(options.io ? { ioBound: true } : {}),
      outputs: { value: { kind: 'data', type: 'float' } },
    },
    loadExecute: async () => async (context: any) => {
      await new Promise((resolve) => setTimeout(resolve, options.ms ?? SLOW_MS));
      if (options.fail) throw new Error(`${moduleId} failed`);
      context.outputs.value.set(1);
    },
  } as DefinitionNodeRegistration;
}

/** Peak overlap per kind of node, from the run's events. */
async function cook(layout: { cpu: number; io?: number; failAt?: number }, lanes: { concurrency: number; ioLanes?: number }) {
  const runtime = createRuntime({
    host: createNodeRuntimeHost({ modules: { resolve: async () => null } }),
    nodes: [fake('test.Cpu'), fake('test.Io', { io: true }), fake('test.Fail', { fail: true, ms: 10 })],
    ...lanes,
  });
  const nodes = [
    ...Array.from({ length: layout.cpu }, (_, i) => ({ id: `c${i}`, module: i === layout.failAt ? 'test.Fail' : 'test.Cpu' })),
    ...Array.from({ length: layout.io ?? 0 }, (_, i) => ({ id: `i${i}`, module: 'test.Io' })),
  ];
  const graph = await runtime.load({ version: '0.2', nodes, connections: [] });
  const live = { c: 0, i: 0 };
  const peak = { c: 0, i: 0 };
  const started: string[] = [];
  graph.subscribe((event: RuntimeEvent) => {
    if (event.type !== 'node:start' && event.type !== 'node:complete') return;
    const kind = event.nodeId.startsWith('c') ? 'c' : 'i';
    if (event.type === 'node:start') {
      started.push(event.nodeId);
      peak[kind] = Math.max(peak[kind], ++live[kind]);
    } else live[kind]--;
  });
  const began = performance.now();
  const result = await graph.run();
  const elapsed = performance.now() - began;
  await runtime.dispose();
  return { result, elapsed, peak, started };
}

describe('cpuLaneLimit', () => {
  const saved = process.env.CASCADE_CPU_LANES;
  afterEach(() => {
    if (saved === undefined) delete process.env.CASCADE_CPU_LANES;
    else process.env.CASCADE_CPU_LANES = saved;
  });

  it('defaults to min(8, cpus - 1) and follows CASCADE_CPU_LANES', () => {
    delete process.env.CASCADE_CPU_LANES;
    const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    expect(cpuLaneLimit()).toBe(Math.max(1, Math.min(8, cpus - 1)));
    process.env.CASCADE_CPU_LANES = '1';
    expect(cpuLaneLimit()).toBe(1);
    process.env.CASCADE_CPU_LANES = '3';
    expect(cpuLaneLimit()).toBe(3);
    for (const bad of ['0', '-2', '1.5', 'many']) {
      process.env.CASCADE_CPU_LANES = bad;
      expect(cpuLaneLimit()).toBe(Math.max(1, Math.min(8, cpus - 1)));
    }
  });
});

describe('CPU lanes', () => {
  it('1 is the old serial run', async () => {
    const { peak, elapsed, result } = await cook({ cpu: 6 }, { concurrency: 1 });
    expect(result.status).toBe('completed');
    expect(peak.c).toBe(1);
    expect(elapsed).toBeGreaterThanOrEqual(6 * SLOW_MS * 0.9);
  });

  it('hold independent nodes to the limit', async () => {
    const { peak, elapsed, result, started } = await cook({ cpu: 8 }, { concurrency: 3 });
    expect(result.status).toBe('completed');
    expect(peak.c).toBe(3);
    expect(elapsed).toBeLessThan(8 * SLOW_MS * 0.7);
    expect(started).toEqual(Array.from({ length: 8 }, (_, i) => `c${i}`));
  });

  it('are counted apart from the ioBound lanes', async () => {
    const { peak } = await cook({ cpu: 6, io: 6 }, { concurrency: 2, ioLanes: 4 });
    expect(peak.c).toBe(2);
    expect(peak.i).toBe(4);
  });
});

describe('the Python limiter', () => {
  it('lets at most `limit` calls run, the rest wait in order, and follows a changing limit', async () => {
    let limit = 2;
    const run = createLimiter(() => limit);
    let live = 0;
    let peak = 0;
    const order: number[] = [];
    const call = (id: number) => run(async () => {
      order.push(id);
      peak = Math.max(peak, ++live);
      await new Promise((resolve) => setTimeout(resolve, 20));
      live--;
    });
    await Promise.all([0, 1, 2, 3, 4, 5].map(call));
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
    limit = 1;
    peak = 0;
    await Promise.all([0, 1, 2].map(call));
    expect(peak).toBe(1);
  });

  it('frees its slot when a call throws', async () => {
    const run = createLimiter(() => 1);
    await expect(run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(run(async () => 'next')).resolves.toBe('next');
  });
});

describe('a failing branch', () => {
  it('fails the run, starts nothing new, and lets the running branches settle', async () => {
    const { result, peak, started } = await cook({ cpu: 8, failAt: 1 }, { concurrency: 4 });
    expect(result.status).toBe('failed');
    expect(result.diagnostics.map((d: { message: string }) => d.message).join('\n')).toContain('test.Fail failed');
    expect(peak.c).toBeLessThanOrEqual(4);
    expect(started.length).toBeLessThan(8);
  });
});

describe('saved outputs', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it('are the same bytes whether the intermediate was still resident or already let go', async () => {
    const project = new ProjectRoot(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-lanes-')));
    roots.push(project.root);
    const dispose = installProjectIo(project, { resident: true });
    try {
      const store = residentImages(project)!;
      const data = new Uint8ClampedArray(64 * 48 * 4);
      for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (Math.imul(i, 2654435761) >>> 13) & 255;
      const kept = store.keep('.cascade-cache/x.png', { width: 64, height: 48, data });
      await settleProjectImages(project);
      const held = path.join(project.root, 'held.png');
      await copyImageFile(project, kept, held);
      (store as unknown as { held: Map<string, unknown> }).held.delete(kept); // over budget under overlap
      expect(store.pixels(kept)).toBeUndefined();
      const evicted = path.join(project.root, 'evicted.png');
      await copyImageFile(project, kept, evicted);
      expect(fs.readFileSync(evicted).equals(fs.readFileSync(held))).toBe(true);
    } finally {
      dispose();
    }
  });
});
