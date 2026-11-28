/**
 * A `cascade.core.Cache` entry holds its image: the PNG a node wrote behind is settled
 * and copied into the entry, so deleting `.cascade-cache` still gives a hit (r4-b, item 6).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runGraph } from '@/cli/runner';
import { listCache } from '@/cli/locks/graphCache';
import { canvasAvailable } from '@/cli/headlessCanvas';
import { installProjectIo, residentImages } from '@/cli/headlessIo';
import { createNodeCacheStore } from '@/cli/nodeCacheStore';
import { ProjectRoot } from '../server/src/project';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('Cache store with a resident image', () => {
  it('settles the write-behind file before it copies, so the entry holds it', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-cache-res-')));
    roots.push(root);
    const dispose = installProjectIo(new ProjectRoot(root), { resident: true });
    try {
      const resident = residentImages({ root })!;
      const pixels = { width: 256, height: 256, data: new Uint8ClampedArray(256 * 256 * 4).map((_, index) => (index * 7) % 251) };
      // keep() returns at once; the PNG is written behind and does not exist yet.
      const relative = resident.keep('.cascade-cache/x.png', pixels);
      expect(fs.existsSync(path.join(root, relative))).toBe(false);
      const store = createNodeCacheStore(path.join(root, 'g.cascade'));
      const written = await store.write('keep', 'k1', { value: { path: relative }, protect: false, manifest: {} });
      const manifest = JSON.parse(fs.readFileSync(path.join(written.path, 'manifest.json'), 'utf8'));
      expect(manifest.files).toHaveLength(1);
      expect(fs.statSync(path.join(written.path, manifest.files[0].ref)).size).toBeGreaterThan(0);
    } finally {
      dispose();
    }
  });
});

describe('Cache entry with an image', () => {
  it('copies the written image into files/ and still hits after .cascade-cache is deleted', async (context) => {
    if (!(await canvasAvailable())) context.skip();
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-cache-img-')));
    roots.push(root);
    await sharp({ create: { width: 32, height: 16, channels: 3, background: '#336699' } }).png().toFile(path.join(root, 'a.png'));
    const file = path.join(root, 'g.cascade');
    fs.writeFileSync(file, JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'pic', module: 'cascade.image.Image', props: { file: 'a.png' } },
        { id: 'inv', module: 'cascade.image.Invert', props: {} },
        { id: 'keep', module: 'cascade.core.Cache', props: {} },
      ],
      connections: [
        [['pic', 0, 'image'], ['inv', 0, 'image']],
        [['inv', 0, 'image'], ['keep', 0, 'value']],
      ],
    }));
    const run = async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await runGraph({ file, json: true });
    };
    await run();
    const [entry] = await listCache(file, 'keep');
    expect(entry).toBeDefined();
    const manifest = JSON.parse(fs.readFileSync(path.join(entry!.path, 'manifest.json'), 'utf8'));
    expect(manifest.files.length).toBeGreaterThan(0);
    for (const item of manifest.files) expect(fs.existsSync(path.join(entry!.path, item.ref))).toBe(true);

    fs.rmSync(path.join(root, '.cascade-cache'), { recursive: true, force: true });
    await run();
    const after = await listCache(file, 'keep');
    expect(after).toHaveLength(1);
    expect(after[0]!.path).toBe(entry!.path);
    // A hit does not rewrite the entry.
    const again = JSON.parse(fs.readFileSync(path.join(entry!.path, 'manifest.json'), 'utf8'));
    expect(again.created).toBe(manifest.created);
    expect(fs.existsSync(path.join(entry!.path, 'manifest.json'))).toBe(true);
  }, 60_000);
});
