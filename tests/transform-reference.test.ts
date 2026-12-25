/**
 * Graphs saved while Transform was 2D (vec2 `translate`, `scale`, `pivot` and
 * one number for `rotate`) keep giving identical output, saved or wired.
 *
 * `fixtures/transform-reference.json` was recorded from the 2D node, before
 * Transform had three dimensions. `bytes` hashes every table of the result down
 * to the sign of zero; `P` is there to read. Never re-record it to make a
 * failure go away. Recording (`CASCADE_RECORD_TRANSFORM_REFERENCE=1`) refuses
 * to replace a fixture.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { diagnoseGraph, openProjectGraph } from '@/cli/projectRuntime';

const FIXTURE = fileURLToPath(new URL('./fixtures/transform-reference.json', import.meta.url));
const RECORD = process.env.CASCADE_RECORD_TRANSFORM_REFERENCE === '1';

/** One output of each type an old wire could come from, driven by `t`. */
const emit = `
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  outputs: {
    float: { kind: 'data', type: 'float' },
    int: { kind: 'data', type: 'int' },
    vec2: { kind: 'data', type: 'vec2' },
    vec2i: { kind: 'data', type: 'vec2i' },
    any: { kind: 'data', type: 'any' },
  },
  props: { t: { type: 'float', default: 1 } },
} as const;
export function execute({ props: { t }, outputs }) {
  outputs.float.set(t * 12.7);
  outputs.int.set(Math.round(t * 30));
  outputs.vec2.set([t * 0.7, -1.3 / t]);
  outputs.vec2i.set([Math.round(t), -2]);
  outputs.any.set([0.1 * t, 1.1]);
}
`;

type Wire = [from: string, output: string, to: string, input: string];
const moved = { translate: [1.1, -2.3], rotate: 33.3, scale: [1.5, 0.7], pivot: [0.2, 0.1] };
const saved = (values: Record<string, unknown>) =>
  Object.entries(values).map(([name, defaultValue]) => ({ name, defaultValue, dataType: name === 'rotate' ? 'float' : 'vec2' }));

const SOURCES = ['rect', 'circle', 'solid'];
const CASES: Record<string, { inputs?: unknown; wires?: Wire[]; frames?: number[] }> = {
  defaults: {},
  map: { inputs: moved },
  list: { inputs: saved(moved) },
  translateOnly: { inputs: { translate: [0.3, 0] } },
  rotateOnly: { inputs: { rotate: 90 } },
  negativeRotate: { inputs: { rotate: -450.5, pivot: [3, -1] } },
  mirrored: { inputs: { scale: [-1, 1] } },
  flattened: { inputs: { scale: [0, 2], rotate: 12 } },
  wired: {
    inputs: { pivot: [0.5, 0.25] },
    wires: [['still', 'vec2', 'move', 'translate'], ['still', 'float', 'move', 'rotate'], ['still', 'vec2', 'move', 'scale']],
  },
  widened: { wires: [['still', 'vec2i', 'move', 'translate'], ['still', 'int', 'move', 'rotate'], ['still', 'any', 'move', 'scale']] },
  subnet: { wires: [['still', 'vec2', 'net', 'input_0'], ['net', 'output_0', 'move', 'pivot']], inputs: { rotate: 20 } },
  animated: {
    wires: [['clock', 'vec2', 'move', 'translate'], ['clock', 'float', 'move', 'rotate'], ['clock', 'vec2', 'move', 'scale'], ['clock', 'any', 'move', 'pivot']],
    frames: [1, 7, 24],
  },
};

const wire = ([from, outputName, to, inputName]: Wire) => ({
  source: { nodeId: from, outputName }, target: { nodeId: to, inputName },
});

function graph(source: string, { inputs, wires = [] }: (typeof CASES)[string]) {
  return {
    version: '0.2',
    nodes: [
      { id: 'rect', module: 'cascade.geo.Rectangle', inputs: { size: [2, 1], center: [0.5, -0.25] } },
      { id: 'circle', module: 'cascade.geo.Circle', inputs: { radius: [1, 0.6] } },
      // 3-wide P with normals: the 2D node moves x and y, and leaves z, N and the winding alone.
      { id: 'box', module: 'cascade.geo.Box', inputs: { size: [1, 2, 3], center: [0.3, 0.2, 0.1] } },
      { id: 'solid', module: 'cascade.geo.Normal', props: { level: 'point' } },
      { id: 'still', module: 'project.Emit' },
      { id: 'clock', module: 'project.Emit', props: { t: { value: 1, expression: '$F * 0.37' } } },
      { id: 'net', module: 'cascade.core.Subnet' },
      { id: 'in', module: 'cascade.core.Input', parent: 'net', props: { inputIndex: 0, dataType: 'vec2' } },
      { id: 'out', module: 'cascade.core.Output', parent: 'net', props: { outputIndex: 0, dataType: 'vec2' } },
      { id: 'move', module: 'cascade.geo.Transform', ...(inputs ? { inputs } : {}) },
    ],
    connections: ([
      ['box', 'geometry', 'solid', 'geometry'],
      ['in', 'output', 'out', 'input'],
      [source, 'geometry', 'move', 'geometry'],
      ...wires,
    ] as Wire[]).map(wire),
  };
}

function digest(value: any): string {
  const hash = createHash('sha256');
  const visit = (item: any): void => {
    if (ArrayBuffer.isView(item)) {
      hash.update(`${item.constructor.name}:${item.byteLength}`);
      hash.update(new Uint8Array(item.buffer, item.byteOffset, item.byteLength));
    } else if (item && typeof item === 'object') {
      for (const key of Object.keys(item).sort()) { hash.update(`${key}{`); visit(item[key]); hash.update('}'); }
    } else hash.update(`${typeof item}:${Object.is(item, -0) ? '-0' : String(item)}`);
  };
  visit(value);
  return hash.digest('hex');
}

let root = '';
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-transform-reference-'));
  fs.mkdirSync(path.join(root, 'nodes', 'Emit'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Emit', 'index.ts'), emit);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'transform-reference' }));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

async function record() {
  const results: Record<string, { size: number; bytes: string; P: number[] }> = {};
  for (const source of SOURCES)
    for (const [name, entry] of Object.entries(CASES)) {
      const opened = await openProjectGraph(path.join(root, 'index.cascade'), graph(source, entry) as any);
      try {
        for (const frame of entry.frames ?? [1]) {
          const cooked = await opened.cook('move', { frame });
          const geometry = cooked.outputs.get('move')?.get('geometry') as any;
          results[`${source} ${name} ${frame}`] = {
            size: geometry.point.P.size, bytes: digest(geometry), P: Array.from(geometry.point.P.data),
          };
        }
      } finally {
        await opened.dispose();
      }
    }
  return results;
}

it('cooks every old Transform graph to the same bytes', async () => {
  const results = await record();
  if (RECORD) {
    if (fs.existsSync(FIXTURE)) throw new Error('The reference exists; it is not re-recorded.');
    fs.writeFileSync(FIXTURE, `${JSON.stringify(results)}\n`);
  }
  // Through JSON, which has no negative zero; `bytes` still tells them apart.
  expect(JSON.parse(JSON.stringify(results))).toEqual(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
}, 60_000);

it('finds nothing wrong with them', async () => {
  for (const entry of Object.values(CASES)) {
    const found = await diagnoseGraph(path.join(root, 'index.cascade'), graph('rect', entry) as any);
    expect(found.errors).toEqual([]);
  }
}, 60_000);
