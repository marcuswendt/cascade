/**
 * `cascade.geo.Render` with and without a graphics card, through the CLI's
 * runtime and its on-disk cache. What matters is that a picture drawn one way
 * is never served to the other, and that software standing in for a card that
 * failed is not stored at all.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listCache } from '@/cli/locks/graphCache';
import { runGraph } from '@/cli/runner';

/** The CLI's gpu host, stood in for: none comes up, or one whose device can do nothing. */
const card = vi.hoisted(() => ({ state: 'none' as 'none' | 'broken' }));

vi.mock('../src/cli/headlessGpu.js', async () => {
  const { createGpuHost } = await import('../packages/runtime/src/gpu.js');
  return {
    createDawnGpuHost: () => createGpuHost({ acquire: async () => {
      if (card.state === 'none') throw new Error('no adapter');
      const device = { destroy() {}, lost: new Promise(() => {}), limits: {} } as unknown as GPUDevice;
      return { device, info: { vendor: 'broken', architecture: '', device: '', description: '' }, limits: {} };
    } }),
  };
});

const roots: string[] = [];
const saved = process.env.CASCADE_CACHE_MIN_MS;
beforeEach(() => {
  process.env.CASCADE_CACHE_MIN_MS = '0';
  card.state = 'none';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (saved === undefined) delete process.env.CASCADE_CACHE_MIN_MS;
  else process.env.CASCADE_CACHE_MIN_MS = saved;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A box through a camera into Render, and optionally a Cache node after it. */
function project(cached = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-render-card-'));
  roots.push(root);
  const file = path.join(root, 'g.cascade');
  fs.writeFileSync(file, JSON.stringify({
    version: '0.2',
    nodes: [
      { id: 'box', module: 'cascade.geo.Box' },
      { id: 'camera', module: 'cascade.core.Camera', props: { translate: [2, 2, 4], rotate: [-25, 27, 0] } },
      { id: 'render', module: 'cascade.geo.Render', props: { size: [320, 240] } },
      ...(cached ? [{ id: 'keep', module: 'cascade.core.Cache' }] : []),
    ],
    connections: [
      [['box', 0, 'geometry'], ['render', 0, 'scene']],
      [['camera', 0, 'camera'], ['render', 0, 'camera']],
      ...(cached ? [[['render', 0, 'asset'], ['keep', 0, 'value']]] : []),
    ],
  }));
  return file;
}

const run = (file: string) => runGraph({ file, json: true });
const entries = async (file: string, node: string) => listCache(file, node);

describe('Render with no card', () => {
  it('keeps the picture, under a key that a card does not read', async () => {
    const file = project();
    await run(file);
    await run(file);
    expect(await entries(file, 'render')).toHaveLength(1);
    card.state = 'broken';
    await run(file);
    // Another key was asked for, and what the failing card gave was not stored under it.
    expect(await entries(file, 'render')).toHaveLength(1);
  });
});

describe('Render with a card that fails', () => {
  it('draws in software, says so, and stores neither the picture nor a Cache of it', async () => {
    card.state = 'broken';
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = project(true);
    await run(file);
    await run(file);
    // Cooked both times: nothing was stored to serve the second run.
    expect(warned.mock.calls.filter(([message]) => String(message).includes('drew in software'))).toHaveLength(2);
    expect(await entries(file, 'render')).toEqual([]);
    expect(await entries(file, 'keep')).toEqual([]);
    expect((await listCache(file)).map((entry) => entry.node)).toEqual(['camera']);
  });
});

/** The same project cooked in another process, on this machine's card (Dawn is not safe inside vitest). */
async function onTheCard(file: string, context: { skip(note: string): never }): Promise<void> {
  let failure: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'tests/fixtures/render-card-child.ts', file], {
        timeout: 60_000, cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, CASCADE_CACHE_MIN_MS: '0' },
      });
      if (stdout.includes('no-adapter')) return context.skip('no Dawn adapter here');
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** The pictures the store holds for `render`, as pixels. */
async function pictures(file: string) {
  return Promise.all((await entries(file, 'render')).map(async ({ key, path: directory }) => {
    const names = fs.readdirSync(directory, { recursive: true }).map(String);
    const png = names.find((name) => name.endsWith('.png'));
    expect(png, `${key} holds ${names.join(', ')}`).toBeDefined();
    const image = await loadImage(path.join(directory, png!));
    const context = createCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
}

describe('Render on this machine\'s card', () => {
  it('draws a solid scene as software does, and keeps the two apart', async (context) => {
    const file = project();
    await onTheCard(file, context);
    expect(await entries(file, 'render')).toHaveLength(1);
    await run(file);
    const [one, other] = await pictures(file);
    expect(other, 'software was served the card\'s entry').toBeDefined();
    let covered = 0;
    let apart = 0;
    for (let at = 0; at < one!.length; at += 4) {
      if (one![at + 3]) covered += 1;
      if ([0, 1, 2, 3].some((c) => Math.abs(one![at + c]! - other![at + c]!) > 16)) apart += 1;
    }
    expect(covered).toBeGreaterThan(5_000);
    expect(apart / covered).toBeLessThan(0.05);
  }, 130_000);
});

describe('Render with lights and no card', () => {
  /** A box in a scene with `count` distant lights, into Render. */
  function lit(count: number) {
    const file = project();
    const graph = JSON.parse(fs.readFileSync(file, 'utf8'));
    graph.nodes.push({ id: 'light', module: 'cascade.scene.Light', props: { type: 'distant' } }, { id: 'scene', module: 'cascade.scene.Scene' });
    graph.connections[0] = [['box', 0, 'geometry'], ['scene', 0, 'inputs']];
    graph.connections.push([['scene', 0, 'scene'], ['render', 0, 'scene']]);
    for (let i = 0; i < count; i += 1) graph.connections.push([['light', 0, 'light'], ['scene', i + 1, 'inputs']]);
    fs.writeFileSync(file, JSON.stringify(graph));
    return file;
  }
  const picture = (file: string) => {
    const folder = path.join(path.dirname(file), '.cascade-cache');
    return fs.readFileSync(path.join(folder, fs.readdirSync(folder).find((name) => name.endsWith('.png'))!));
  };

  it('keeps the plain picture, warns once, and refuses more than 32', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unlit = lit(0);
    await run(unlit);
    const said = () => warn.mock.calls.filter(([message]) => String(message).includes("lights"));
    expect(said()).toEqual([]);
    const first = lit(1);
    await run(first);
    await run(lit(2));
    expect(picture(first).equals(picture(unlit))).toBe(true);
    expect(said()).toHaveLength(1);
    await expect(run(lit(33))).rejects.toThrow("at most 32 lights");
  });
});
