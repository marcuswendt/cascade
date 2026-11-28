import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { uploadPixels } from '../server/src/runtime/gpu';

// Unit part: padding and validation with a fake device, so it runs everywhere.
describe('uploadPixels', () => {
  function fake(width: number, height: number) {
    const bytesPerRow = Math.ceil(width * 4 / 256) * 256;
    const staging = new Uint8Array(bytesPerRow * height);
    const buffer = { getMappedRange: () => staging.buffer, unmap: vi.fn(), destroy: vi.fn() };
    const encoder = { copyBufferToTexture: vi.fn(), finish: () => ({}) };
    const texture = { destroy: vi.fn() };
    const device = {
      createTexture: vi.fn(() => texture), createBuffer: vi.fn(() => buffer),
      createCommandEncoder: () => encoder,
      queue: { submit: vi.fn(), onSubmittedWorkDone: vi.fn(async () => {}) },
    };
    return { staging, buffer, encoder, texture, bytesPerRow, device: device as unknown as GPUDevice };
  }

  it('pads each row to 256 bytes and destroys the staging buffer', async () => {
    const f = fake(2, 2);
    await uploadPixels(f.device, { width: 2, height: 2, data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) });
    expect([...f.staging.subarray(0, 8)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...f.staging.subarray(256, 264)]).toEqual([9, 10, 11, 12, 13, 14, 15, 16]);
    expect(f.encoder.copyBufferToTexture).toHaveBeenCalledWith(expect.objectContaining({ bytesPerRow: 256, rowsPerImage: 2 }), expect.anything(), [2, 2]);
    expect(f.buffer.destroy).toHaveBeenCalledOnce();
  });

  it('rejects a byte count that does not match the size, before touching the device', async () => {
    const f = fake(2, 2);
    await expect(uploadPixels(f.device, { width: 2, height: 2, data: new Uint8Array(15) })).rejects.toThrow('width*height*4');
    expect(f.device.createTexture).not.toHaveBeenCalled();
  });

  it('destroys the texture it made when the copy fails', async () => {
    const f = fake(1, 1);
    (f.device.queue.submit as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => { throw new Error('device lost'); });
    await expect(uploadPixels(f.device, { width: 1, height: 1, data: new Uint8Array(4) })).rejects.toThrow('device lost');
    expect(f.texture.destroy).toHaveBeenCalledOnce();
    expect(f.buffer.destroy).toHaveBeenCalledOnce();
  });
});

// Native part: a child process, so a segfault fails this test instead of the
// runner, and a machine without Dawn or an adapter skips cleanly.
describe('upload and readback on a real Dawn adapter', () => {
  async function child(mode: string, context: { skip(note: string): never }) {
    let stdout: string;
    try {
      ({ stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'tests/fixtures/dawn-roundtrip.ts', mode], { timeout: 90_000, cwd: fileURLToPath(new URL('..', import.meta.url)) }));
    } catch (error) {
      const failure = error as { signal?: string; code?: number | string };
      throw new Error(`Dawn child died (signal ${failure.signal ?? 'none'}, code ${failure.code ?? 'none'})`, { cause: error });
    }
    const last = JSON.parse(stdout.trim().split('\n').pop() ?? '{}') as { skip?: string; ok?: boolean };
    if (last.skip) return context.skip(`no Dawn adapter here: ${last.skip}`);
    return last;
  }
  it('round-trips byte-identically, 1 px to 4K', async (context) => {
    expect((await child('trip', context))?.ok).toBe(true);
  }, 100_000);
});
