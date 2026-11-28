/**
 * Pixel golden for the headless chain path (round 5, overhead lane): an Image
 * source (not Noise, so the guard does not depend on the generator code) through
 * Blur, Levels, Blur, Levels. The image is over 4 MiB, so it takes the chunked
 * parallel content address; the second run is served from the node cache. Both
 * must give the same decoded pixels as the build before the overhead changes
 * (hash taken on c2cf597). The hash is of decoded raw pixels, not PNG bytes, so
 * an encoder upgrade does not trip it.
 */
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';

const sharp = await import('sharp').then((module) => module.default).catch(() => null);

const GOLDEN = '16ea4eebe49a9d5f';

const node = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, props });
const wire = (from: string, to: string) => ({ source: { nodeId: from, outputName: 'image' }, target: { nodeId: to, inputName: 'image' } });

async function rawHash(file: string): Promise<string> {
  const { data } = await sharp!(file).raw().toBuffer({ resolveWithObject: true });
  return crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
}

describe.skipIf(!sharp)('headless chain pixel golden', () => {
  it('Image source chain gives the golden pixels cold and from cache', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-overhead-golden-'));
    const w = 1600;
    const h = 1200; // 5.5 MB of RGB: over the 4 MiB chunked-address threshold
    const px = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      px[i] = (x * 255 / w + ((x * y) % 7)) & 255;
      px[i + 1] = (y * 255 / h) & 255;
      px[i + 2] = ((x ^ y) & 255);
    }
    try {
      await sharp!(px, { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 1 }).toFile(path.join(root, 'src.png'));
      const nodes = [node('s', 'cascade.image.Image', { file: 'src.png' }), node('b0', 'cascade.image.Blur', { radius: 3 }), node('v1', 'cascade.image.Levels', { gamma: 1.1 }), node('b2', 'cascade.image.Blur', { radius: 3 }), node('v3', 'cascade.image.Levels', { gamma: 0.5 })];
      const connections = [wire('s', 'b0'), wire('b0', 'v1'), wire('v1', 'b2'), wire('b2', 'v3')];
      fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'golden', writes: ['out1', 'out2'] }));
      fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify({ version: '0.2', nodes, connections }));
      const log = console.log;
      console.log = () => {};
      try {
        await runGraph({ file: path.join(root, 'g.cascade'), out: path.join(root, 'out1') });
        await runGraph({ file: path.join(root, 'g.cascade'), out: path.join(root, 'out2') });
      } finally {
        console.log = log;
      }
      const cold = await rawHash(path.join(root, 'out1/v3.png'));
      const cached = await rawHash(path.join(root, 'out2/v3.png'));
      expect(cached).toBe(cold);
      expect(cold).toBe(GOLDEN);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
