import assert from 'node:assert/strict';
import { createDawnGpuHost } from '../../src/cli/headlessGpu';
import { readTexture, uploadPixels } from '../../server/src/runtime/gpu';

// Executed in a child by tests/gpu-upload-readback.test.ts: a native segfault
// (exit 139, signal SIGSEGV) must fail one test, not kill the runner. Prints
// {"skip": reason} and exits 0 when this machine has no Dawn or no adapter.
//
// Goes through createDawnGpuHost, the way the CLI does, and exits naturally.
const mode = 'trip';

const host = createDawnGpuHost();
let device: GPUDevice;
try {
  await host.ensure();
  device = host.device;
} catch (error) {
  console.log(JSON.stringify({ skip: error instanceof Error ? error.message : String(error) }));
  process.exit(0);
}

{
  // Round trip: byte-identical for widths whose rows are and are not 256-aligned.
  for (const [width, height] of [[1, 1], [33, 17], [64, 5], [65, 3], [1000, 7], [3840, 2160]] as const) {
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 8) * 7) & 255;
    const texture = await uploadPixels(device, { data, width, height });
    try {
      const back = await readTexture(device, texture);
      assert.equal(back.width, width);
      assert.equal(back.height, height);
      assert.ok(Buffer.from(back.data).equals(Buffer.from(data)), `round trip differs at ${width}x${height}`);
    } finally { texture.destroy(); }
  }
  console.log(JSON.stringify({ ok: true, mode }));
}
await host.dispose();
