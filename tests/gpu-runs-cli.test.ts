// `cascade run --gpu-runs` through the project runtime: nodes named with --node
// or --out-node keep their outputs, the rest of a chain is fused into its tail.
// Runs with or without a Dawn device: with none, the fused run falls back to libvips.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installHeadlessCanvas } from '../src/cli/headlessCanvas';
import { runDeterministicProjectGraph } from '../src/cli/projectRuntime';

const stdlib = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, position: [0, 0], source: 'stdlib', props });
const wire = (from: string, to: string) => [[from, 0, 'image'], [to, 0, 'image']];
const document = {
  version: '0.2',
  nodes: [
    stdlib('src', 'cascade.image.Image', { file: 'in.png' }),
    stdlib('l1', 'cascade.image.Levels', { inBlack: 0.1, inWhite: 0.9, gamma: 1.3 }),
    stdlib('blur', 'cascade.image.Blur', { method: 'gaussian', radius: 3 }),
    stdlib('l2', 'cascade.image.Levels', { inBlack: 0.05, inWhite: 0.95, gamma: 0.8 }),
  ],
  connections: [wire('src', 'l1'), wire('l1', 'blur'), wire('blur', 'l2')],
};

let root = '';
let previous: string | undefined;
let host: Awaited<ReturnType<typeof installHeadlessCanvas>> | undefined;
beforeEach(async () => {
  previous = process.env.CASCADE_GPU_RUNS;
  process.env.CASCADE_GPU_RUNS = '1';
  host = await installHeadlessCanvas();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-gpu-cli-'));
  const raw = Buffer.alloc(32 * 24 * 4);
  for (let i = 0; i < raw.length; i += 4) { raw[i] = (i * 7) & 255; raw[i + 1] = (i * 3) & 255; raw[i + 2] = 90; raw[i + 3] = 255; }
  await sharp(raw, { raw: { width: 32, height: 24, channels: 4 } }).png().toFile(path.join(root, 'in.png'));
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'gpu-cli', libraries: [] }));
  fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify(document));
});
afterEach(async () => {
  await host?.dispose();
  if (previous === undefined) delete process.env.CASCADE_GPU_RUNS; else process.env.CASCADE_GPU_RUNS = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

async function outputs(keep?: string[]): Promise<Record<string, boolean>> {
  const seen: Record<string, boolean> = {};
  await runDeterministicProjectGraph(path.join(root, 'g.cascade'), document, undefined, undefined, async (graph) => {
    for (const id of ['l1', 'blur', 'l2']) seen[id] = graph.getOutput(id, 'image') !== undefined;
  }, keep);
  return seen;
}

describe('cascade run --gpu-runs: which outputs exist', () => {
  it('fuses the middle of a chain into its sink when nothing is named', async () => {
    expect(await outputs()).toEqual({ l1: false, blur: false, l2: true });
  });
  it('keeps the nodes named by --node or --out-node as real outputs', async () => {
    // blur is named, so it ends the run before it: l1 is a run of one and cooks alone.
    expect(await outputs(['blur'])).toEqual({ l1: true, blur: true, l2: true });
  });
});
