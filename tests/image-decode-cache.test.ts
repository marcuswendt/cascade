/**
 * One decode per distinct source per run (round 3, 26 Nov).
 *
 * The storyboard decoded the same ten PNGs three times: two Stack nodes and a
 * ContactSheet each read the project file and decoded it again. `readPixels`
 * now holds a run's decoded sources, and ContactSheet reads through it, so the
 * count of `createImageBitmap` calls equals the number of distinct files.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { AssetCapability, ImagePixels } from '../packages/contracts/src/index.js';
import { createBrowserRuntimeHost } from '../packages/runtime/src/browser.js';
import { createRuntime } from '../packages/runtime/src/index.js';
import { canvasAvailable, installHeadlessCanvas, type CanvasHost } from '@/cli/headlessCanvas';

const DIR = path.resolve('tests/fixtures/image-golden');
const available = await canvasAvailable();
let host: CanvasHost | null = null;

beforeAll(async () => {
  if (available) host = await installHeadlessCanvas();
});
afterAll(() => host?.dispose());

function assets(counts: { reads: number }): AssetCapability {
  const kept = new Map<string, ImagePixels>();
  let sequence = 0;
  return {
    async read(ref) {
      counts.reads += 1;
      return new Uint8Array(fs.readFileSync(path.join(DIR, ref.path)));
    },
    async write(_data, metadata) {
      return { path: `.generated/${++sequence}-${metadata.suggestedName}`, mediaType: metadata.mediaType };
    },
    async keepImage(pixels, metadata) {
      const name = `.kept/${++sequence}-${metadata.suggestedName}`;
      kept.set(name, pixels);
      return { path: name, mediaType: 'image/png' };
    },
    imagePixels: (ref) => kept.get(ref.path),
    async list() {
      return ['input.png', 'input2.png'];
    },
  };
}

describe.skipIf(!available)('decoded sources per run', () => {
  it('two Stacks and a ContactSheet over the same two files decode each file once', async () => {
    const counts = { reads: 0 };
    const original = globalThis.createImageBitmap;
    let decodes = 0;
    vi.stubGlobal('createImageBitmap', async (...args: Parameters<typeof createImageBitmap>) => {
      decodes += 1;
      return original(...args);
    });
    try {
      const runtime = createRuntime({
        host: createBrowserRuntimeHost({ modules: { resolve: async () => null }, assets: assets(counts) }),
      });
      const link = (from: string, to: string) => [[from, 0, 'list'], [to, 0, 'list']];
      const graph = await runtime.load({
        version: '0.2',
        nodes: [
          { id: 'folder', module: 'cascade.image.Folder', position: [0, 0], props: { pattern: 'input*.png' } },
          { id: 'mean', module: 'cascade.image.Stack', position: [200, 0], props: { mode: 'mean', size: [48, 36] } },
          { id: 'max', module: 'cascade.image.Stack', position: [200, 100], props: { mode: 'max', size: [48, 36] } },
          { id: 'sheet', module: 'cascade.image.ContactSheet', position: [400, 0], props: {} },
        ],
        connections: [link('folder', 'mean'), link('folder', 'max'), link('folder', 'sheet')],
      } as never);
      const result = await graph.run();
      expect(result.status, JSON.stringify(result)).toBe('completed');
      await graph.dispose();
      await runtime.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
    // The sheet draws from pixels, not bytes, so only the two distinct files decode.
    expect({ decodes, reads: counts.reads }).toEqual({ decodes: 2, reads: 2 });
  });
});
