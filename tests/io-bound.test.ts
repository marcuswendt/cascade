/**
 * `ioBound` nodes: a node definition that waits on the network counts against
 * its own lane limit (default 8, `CASCADE_IO_LANES`), so independent ones
 * overlap with the CPU limit at 1; start order and the pool growth that keeps
 * Python from serialising them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntime } from '../packages/runtime/src/runtime';
import { createNodeRuntimeHost } from '../packages/runtime/src/node';
import type { DefinitionNodeRegistration, RuntimeEvent } from '../packages/runtime/src/types';
import { validateNodeDefinition } from '../packages/contracts/src/validate';
import { modelDefinition } from '../packages/runtime/src/builtins/gen/definitions';
import { ProjectRoot } from '../server/src/project.js';
import { runStage } from '../server/src/runtime/stage.js';
import { installProjectStages, ioLaneLimit, noteIoActive } from '@/cli/projectStages';

const NODES = 8;
const SLOW_MS = 200;

function slowNode(moduleId: string, ioBound: boolean): DefinitionNodeRegistration {
  return {
    kind: 'definition-v1',
    moduleId,
    definition: { apiVersion: 1, runsOn: 'portable', ...(ioBound ? { ioBound: true } : {}), outputs: { value: { kind: 'data', type: 'float' } } },
    loadExecute: async () => async (context: any) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      context.outputs.value.set(1);
    },
  } as DefinitionNodeRegistration;
}

async function cook(options: { ioBound: boolean; concurrency: number; ioLanes?: number; onIoActive?: (n: number) => void }) {
  const runtime = createRuntime({
    host: createNodeRuntimeHost({ modules: { resolve: async () => null } }),
    nodes: [slowNode('test.Slow', options.ioBound)],
    concurrency: options.concurrency,
    ...(options.ioLanes !== undefined ? { ioLanes: options.ioLanes } : {}),
    ...(options.onIoActive ? { onIoActive: options.onIoActive } : {}),
  });
  const ids = Array.from({ length: NODES }, (_, index) => `n${index}`);
  const graph = await runtime.load({
    version: '0.2',
    nodes: ids.map((id) => ({ id, module: 'test.Slow' })),
    connections: [],
  });
  const starts: string[] = [];
  let live = 0;
  let peak = 0;
  graph.subscribe((event: RuntimeEvent) => {
    if (event.type === 'node:start') { starts.push(event.nodeId); peak = Math.max(peak, ++live); }
    if (event.type === 'node:complete') live--;
  });
  const began = performance.now();
  const result = await graph.run();
  const elapsed = performance.now() - began;
  await runtime.dispose();
  return { result, elapsed, starts, peak, ids };
}

// Each test waits on 200 ms timers in its own runtime, so they overlap.
describe.concurrent('ioBound nodes', () => {
  it('overlap with the CPU limit at 1, in graph order', async () => {
    const { result, elapsed, starts, peak, ids } = await cook({ ioBound: true, concurrency: 1, ioLanes: 8 });
    expect(result.status).toBe('completed');
    expect(elapsed).toBeLessThan(NODES * SLOW_MS * 0.5);
    expect(peak).toBe(NODES);
    expect(starts).toEqual(ids);
  });

  it('keep the same start order as a serial run', async () => {
    const serial = await cook({ ioBound: false, concurrency: 1 });
    const io = await cook({ ioBound: true, concurrency: 1, ioLanes: 8 });
    expect(io.starts).toEqual(serial.starts);
  });

  it('stay serial without I/O lanes, and when the node is not ioBound', async () => {
    const off = await cook({ ioBound: true, concurrency: 1 });
    expect(off.peak).toBe(1);
    const cpu = await cook({ ioBound: false, concurrency: 1, ioLanes: 8 });
    expect(cpu.peak).toBe(1);
    expect(cpu.elapsed).toBeGreaterThanOrEqual(NODES * SLOW_MS * 0.9);
  });

  it('are held to the I/O lane limit, not the CPU one', async () => {
    const { peak, result } = await cook({ ioBound: true, concurrency: 1, ioLanes: 3 });
    expect(result.status).toBe('completed');
    expect(peak).toBe(3);
  });

  it('report how many are cooking, so the stage pool can follow', async () => {
    const seen: number[] = [];
    await cook({ ioBound: true, concurrency: 1, ioLanes: 4, onIoActive: (n) => seen.push(n) });
    expect(Math.max(...seen)).toBe(4);
    expect(seen[seen.length - 1]).toBe(0);
  });
});

describe('ioLaneLimit', () => {
  const saved = process.env.CASCADE_IO_LANES;
  afterEach(() => {
    if (saved === undefined) delete process.env.CASCADE_IO_LANES;
    else process.env.CASCADE_IO_LANES = saved;
  });

  it('defaults to 8 and follows CASCADE_IO_LANES', () => {
    delete process.env.CASCADE_IO_LANES;
    expect(ioLaneLimit()).toBe(8);
    process.env.CASCADE_IO_LANES = '3';
    expect(ioLaneLimit()).toBe(3);
    process.env.CASCADE_IO_LANES = '0';
    expect(ioLaneLimit()).toBe(8);
    process.env.CASCADE_IO_LANES = 'many';
    expect(ioLaneLimit()).toBe(8);
  });
});

describe('ioBound in definitions', () => {
  it('is accepted as a boolean and rejected otherwise', () => {
    const base = { apiVersion: 1, runsOn: 'portable' };
    expect(validateNodeDefinition({ ...base, ioBound: true })).toEqual([]);
    expect(validateNodeDefinition({ ...base, ioBound: 'yes' }).map((d) => d.code)).toContain('definition/invalid-io-bound');
  });

  it('is set on gen.Model', () => {
    expect((modelDefinition as { ioBound?: boolean }).ioBound).toBe(true);
  });
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function sleepyProject(seconds: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-io-pool-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.writeFileSync(path.join(root, 'runtime', 'stages.py'), 'print("{}")\n');
  fs.writeFileSync(path.join(root, 'runtime', 'worker.py'), [
    'import json, os, sys, time',
    'for line in sys.stdin:',
    '    req = json.loads(line)',
    `    time.sleep(${seconds})`,
    '    print(json.dumps({"id": req["id"], "ok": True, "result": {"pid": os.getpid(), "value": req["args"]["value"]}}), flush=True)',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({
    exec: { stages: { entrypoint: 'runtime/stages.py', worker: 'runtime/worker.py' } },
  }));
  return new ProjectRoot(root);
}

describe('stage pool with ioBound nodes', () => {
  it('grows past its size while ioBound nodes are cooking, and falls back after', async () => {
    const dispose = installProjectStages(sleepyProject(0.4), { poolSize: 1 });
    try {
      await runStage('warm', { value: 0 });
      // One worker answers one request at a time.
      const flat = await Promise.all([1, 2].map((value) => runStage<{ pid: number }>('sleep', { value })));
      expect(new Set(flat.map((answer) => answer.pid)).size).toBe(1);

      noteIoActive(2);
      // New values each time: an identical stage call is answered from the stage cache.
      const grown = await Promise.all([11, 12].map((value) => runStage<{ pid: number }>('sleep', { value })));
      expect(new Set(grown.map((answer) => answer.pid)).size).toBe(2);

      noteIoActive(0);
      const back = await Promise.all([21, 22, 23].map((value) => runStage<{ pid: number }>('sleep', { value })));
      // Two workers now exist; the cap is back to 1 so no third starts.
      expect(new Set(back.map((answer) => answer.pid)).size).toBeLessThanOrEqual(2);
    } finally {
      dispose();
    }
  }, 20000);
});
