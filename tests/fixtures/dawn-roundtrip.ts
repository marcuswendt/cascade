import assert from 'node:assert/strict';
import { requestDeviceWithAdapterLimits } from '../../packages/runtime/src/gpu';
import { readTexture, TextureUsage, uploadPixels } from '../../server/src/runtime/gpu';

// Executed in a child by tests/gpu-upload-readback.test.ts: a native segfault
// (exit 139, signal SIGSEGV) must fail one test, not kill the runner. Prints
// {"skip": reason} and exits 0 when this machine has no Dawn or no adapter.
//
// argv[2]: "stress" (the crash pattern) or "trip" (upload/readback round trips).
// One Dawn instance and one device per process on purpose: creating a second
// device after destroying the first is a separate, unfixed fragility.
const mode = process.argv[2] ?? 'stress';

let dawn: typeof import('webgpu');
let gpu: GPU | undefined;
let device: GPUDevice;
try {
  dawn = await import('webgpu');
  gpu = dawn.create([]);
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter');
  if (process.argv[3] === 'hold') (globalThis as { __adapter?: unknown }).__adapter = adapter;
  device = await requestDeviceWithAdapterLimits(adapter);
} catch (error) {
  console.log(JSON.stringify({ skip: error instanceof Error ? error.message : String(error) }));
  process.exit(0);
}

const HEAD = `struct P { a: f32, b: f32, c: f32, d: f32, e: f32, dx: i32, dy: i32, sigma: f32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> p: P;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let d = textureDimensions(dst);
  if (id.x >= d.x || id.y >= d.y) { return; }
  let xy = vec2<i32>(i32(id.x), i32(id.y));
`;
const BODIES = [
  `let c = textureLoad(src, xy, 0);
  let n = clamp((c.rgb - vec3<f32>(p.a)) / (p.b - p.a), vec3<f32>(0.0), vec3<f32>(1.0));
  textureStore(dst, xy, vec4<f32>(pow(n, vec3<f32>(p.c)) * (p.e - p.d) + vec3<f32>(p.d), c.a));`,
  `let lim = vec2<i32>(i32(d.x) - 1, i32(d.y) - 1);
  var acc = vec4<f32>(0.0); var wsum = 0.0;
  for (var k: i32 = -8; k <= 8; k = k + 1) {
    let w = exp(-f32(k * k) / (2.0 * p.sigma * p.sigma));
    acc = acc + w * textureLoad(src, clamp(xy + vec2<i32>(k * p.dx, k * p.dy), vec2<i32>(0, 0), lim), 0);
    wsum = wsum + w;
  }
  textureStore(dst, xy, acc / wsum);`,
  `let b = xy * 2;
  textureStore(dst, xy, (textureLoad(src, b, 0) + textureLoad(src, b + vec2<i32>(1, 0), 0) + textureLoad(src, b + vec2<i32>(0, 1), 0) + textureLoad(src, b + vec2<i32>(1, 1), 0)) * 0.25);`,
  `let base = textureLoad(src, xy, 0);
  textureStore(dst, xy, vec4<f32>(mix(base.rgb, base.rgb * base.rgb, vec3<f32>(p.a)), 1.0));`,
];

process.stderr.write('device ready\n');
const usage = TextureUsage.COPY_SRC | TextureUsage.COPY_DST | TextureUsage.STORAGE_BINDING | TextureUsage.TEXTURE_BINDING;

if (mode === 'stress') {
  // The crash pattern: build compute pipelines, spend time in plain JavaScript
  // without letting the event loop turn, read back straight away. Without the
  // yield in readTexture this segfaulted about half the runs on webgpu 0.6.0
  // and 0.6.2 (28 Nov 2026), on the first readback after the device exists.
  const texture = device.createTexture({ size: [1024, 1024], format: 'rgba8unorm', usage });
  process.stderr.write('texture\n');
  const held: unknown[] = [];
  const pipelines: GPUComputePipeline[] = BODIES.map((body) => {
    const module = device.createShaderModule({ code: `${HEAD}  ${body}\n}` });
    if (process.argv[4] === 'holdmod') held.push(module);
    return device.createComputePipeline({ layout: 'auto', compute: { entryPoint: 'main', module } });
  });
  assert.ok(held.length <= 4);
  process.stderr.write('pipelines\n');
  const BUSY = () => { for (const until = performance.now() + 20; performance.now() < until;) { /* busy */ } };
  if (process.argv[3]?.startsWith('wait:')) { await new Promise((r) => setTimeout(r, Number(process.argv[3]?.slice(5)))); BUSY(); }
  else if (process.argv[3] === 'sleep50') { await new Promise((r) => setTimeout(r, 50)); BUSY(); }
  else if (process.argv[3] === 'asyncpipes') {
    for (const body of BODIES) await device.createComputePipelineAsync({ layout: 'auto', compute: { entryPoint: 'main', module: device.createShaderModule({ code: `${HEAD}  ${body}\n// a\n}` }) } });
    BUSY();
  } else if (process.argv[3] === 'dispatch') {
    const src = device.createTexture({ size: [64, 64], format: 'rgba8unorm', usage });
    const dst = device.createTexture({ size: [64, 64], format: 'rgba8unorm', usage });
    const ub = device.createBuffer({ size: 32, usage: 64 | 8 });
    for (const pipe of pipelines) {
      const enc = device.createCommandEncoder(); const pass = enc.beginComputePass(); pass.setPipeline(pipe);
      pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: src.createView() }, { binding: 1, resource: dst.createView() }, { binding: 2, resource: { buffer: ub } }] }));
      pass.dispatchWorkgroups(8, 8); pass.end(); device.queue.submit([enc.finish()]);
    }
    await device.queue.onSubmittedWorkDone();
    BUSY();
  }
  else if (process.argv[3] === 'idle') { await device.queue.onSubmittedWorkDone(); for (const until = performance.now() + 20; performance.now() < until;) { /* busy */ } }
  else if (process.argv[3] === 'immediate') { await new Promise((r) => setImmediate(r)); for (const until = performance.now() + 20; performance.now() < until;) { /* busy */ } }
  else if (process.argv[3] === 'sleep1') { await new Promise((r) => setTimeout(r, 1)); for (const until = performance.now() + 20; performance.now() < until;) { /* busy */ } }
  else if (process.argv[3] === 'sleep') await new Promise((r) => setTimeout(r, 20));
  else if (process.argv[3] === 'nowait') { /* nothing */ }
  else for (const until = performance.now() + 20; performance.now() < until;) { /* busy: the loop must not turn */ }
  process.stderr.write('waited\n');
  for (let i = 0; i < 20; i++) {
    const pixels = await readTexture(device, texture);
    assert.equal(pixels.data.length, 1024 * 1024 * 4);
  }
  assert.equal(pipelines.length, 4);
  texture.destroy();
  console.log(JSON.stringify({ ok: true, mode, readbacks: 20 }));
} else {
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
process.stderr.write('before destroy\n');
device.destroy();
process.stderr.write('destroyed\n');
gpu = undefined;
process.exit(0);
