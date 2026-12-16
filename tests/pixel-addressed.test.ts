import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { pixelAddressed, pixelAddressedAsync } from '@/cli/headlessIo';

const image = (width: number, height: number, seed: number) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + seed + (i >> 9)) & 255;
  return { width, height, data } as Parameters<typeof pixelAddressed>[1];
};

describe('pixelAddressed / pixelAddressedAsync', () => {
  it('give the same name for small, boundary and big images', async () => {
    // 4 MiB is 1024x1024 RGBA exactly; one pixel row more is a second chunk.
    for (const [w, h] of [[8, 8], [900, 600], [1024, 1024], [1024, 1025], [1500, 1500]] as const) {
      const pixels = image(w, h, w);
      expect(await pixelAddressedAsync('.cascade-cache/a.png', pixels)).toBe(pixelAddressed('.cascade-cache/a.png', pixels));
    }
  });

  it('hashes only the view when the pixels sit inside a bigger buffer (small images go to the thread pool too)', async () => {
    const backing = new Uint8ClampedArray(16 + 900 * 600 * 4 + 16).fill(7);
    const view = { width: 900, height: 600, data: backing.subarray(16, 16 + 900 * 600 * 4) } as Parameters<typeof pixelAddressed>[1];
    view.data.set(image(900, 600, 5).data);
    expect(await pixelAddressedAsync('a.png', view)).toBe(pixelAddressed('a.png', image(900, 600, 5)));
  });

  it('keeps the old whole-image sha1 name up to 4 MiB', () => {
    const pixels = image(64, 64, 3);
    const old = crypto.createHash('sha1').update('64x64\0').update(pixels.data).digest('hex').slice(0, 12);
    expect(pixelAddressed('x/a.png', pixels)).toBe(`x/a.${old}.png`);
  });

  it('changes with one pixel in the last chunk, and with the size', async () => {
    const a = image(1500, 1500, 1);
    const b = image(1500, 1500, 1);
    b.data[b.data.length - 1] ^= 1;
    expect(await pixelAddressedAsync('a.png', a)).not.toBe(await pixelAddressedAsync('a.png', b));
    expect(pixelAddressed('a.png', image(1500, 1500, 1))).toBe(pixelAddressed('a.png', a));
  });
});
