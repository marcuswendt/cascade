/**
 * The GPU side of run fusion (`packages/runtime/src/builtins/image/gpuRuns.ts`):
 * a chain of image operations on one Dawn device. One upload of the head and of
 * each layer, ping-pong `rgba8unorm` textures between the operations, one
 * command encoder, one readback.
 *
 * Dawn crashes when the main thread blocks while a device is young, so nothing
 * here blocks: parameter and table buffers are `mappedAtCreation` (queue
 * writeBuffer crashed in earlier probes), pipelines come from
 * `createComputePipelineAsync` and are cached on the host.
 *
 * Byte-exact where the maths is integer: the lookup operations use the very
 * tables the u8 kernels use. Blur uses libvips' integer taps with clamped edges,
 * horizontal pass first, but libvips' own rounding is not a function of the tap
 * sum (its vector path), so Blur lands within 2 of it, byte-exact only for the
 * tiny kernels. Composite is float maths on the bytes, within 2 of libvips
 * (`tests/gpu-runs-native.test.ts` states the measured tolerances).
 */
import type { ImagePixels } from '../../packages/contracts/src/index.js';
import type { GpuHost } from '../../packages/runtime/src/gpu.js';
import type { GpuRunOp, PixelBackend } from '../../packages/runtime/src/builtins/image/gpuRuns.js';
import { BufferUsage, readTexture, TextureUsage, uploadPixels } from '../../server/src/runtime/gpu.js';

/** Index into the composite shader's `blend` parameter. */
export const BLEND_IDS: Readonly<Record<string, number>> = {
  normal: 0, multiply: 1, screen: 2, overlay: 3, 'hard-light': 4, darken: 5, lighten: 6, difference: 7, exclusion: 8, add: 9, 'linear-dodge': 9,
};

export const WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<storage, read> params: array<u32>;
@group(0) @binding(3) var layer: texture_2d<f32>;

fn bytes(v: vec4<f32>) -> vec4<u32> { return vec4<u32>(round(v * 255.0)); }
fn store(xy: vec2<u32>, v: vec4<u32>) { textureStore(dst, vec2<i32>(xy), vec4<f32>(v) / 255.0); }

// params: 4 x 256 lookup bytes (r, g, b, a), one u32 each.
@compute @workgroup_size(16, 16)
fn tables(@builtin(global_invocation_id) id: vec3<u32>) {
  let dims = textureDimensions(src);
  if (id.x >= dims.x || id.y >= dims.y) { return; }
  let p = bytes(textureLoad(src, vec2<i32>(id.xy), 0));
  store(id.xy, vec4<u32>(params[p.x], params[256u + p.y], params[512u + p.z], params[768u + p.w]));
}

// params: [half, scale, taps...]; libvips integer convolution, clamped edges.
fn blur(id: vec3<u32>, horizontal: bool) {
  let dims = textureDimensions(src);
  if (id.x >= dims.x || id.y >= dims.y) { return; }
  let half = i32(params[0]);
  let scale = params[1];
  var sum = vec4<u32>(0u);
  for (var i = -half; i <= half; i = i + 1) {
    var at = vec2<i32>(id.xy);
    if (horizontal) { at.x = clamp(at.x + i, 0, i32(dims.x) - 1); } else { at.y = clamp(at.y + i, 0, i32(dims.y) - 1); }
    sum = sum + bytes(textureLoad(src, at, 0)) * params[2u + u32(i + half)];
  }
  store(id.xy, (sum + vec4<u32>(scale / 2u)) / vec4<u32>(scale));
}
@compute @workgroup_size(16, 16)
fn blurH(@builtin(global_invocation_id) id: vec3<u32>) { blur(id, true); }
@compute @workgroup_size(16, 16)
fn blurV(@builtin(global_invocation_id) id: vec3<u32>) { blur(id, false); }

fn blend(mode: u32, b: vec3<f32>, l: vec3<f32>) -> vec3<f32> {
  switch (mode) {
    case 1u: { return b * l; }
    case 2u: { return b + l - b * l; }
    case 3u: { return select(1.0 - 2.0 * (1.0 - b) * (1.0 - l), 2.0 * b * l, b <= vec3<f32>(0.5)); }
    case 4u: { return select(1.0 - 2.0 * (1.0 - b) * (1.0 - l), 2.0 * b * l, l <= vec3<f32>(0.5)); }
    case 5u: { return min(b, l); }
    case 6u: { return max(b, l); }
    case 7u: { return abs(b - l); }
    case 8u: { return b + l - 2.0 * b * l; }
    case 9u: { return min(b + l, vec3<f32>(1.0)); }
    default: { return l; }
  }
}

// params: [blend id, opacity as f32 bits]. Opaque base: the blended layer, as bytes, laid over the base at the layer's coverage.
@compute @workgroup_size(16, 16)
fn composite(@builtin(global_invocation_id) id: vec3<u32>) {
  let dims = textureDimensions(src);
  if (id.x >= dims.x || id.y >= dims.y) { return; }
  let b = textureLoad(src, vec2<i32>(id.xy), 0);
  let l = textureLoad(layer, vec2<i32>(id.xy), 0);
  let solid = round(clamp(blend(params[0], b.rgb, l.rgb), vec3<f32>(0.0), vec3<f32>(1.0)) * 255.0);
  let coverage = round(l.a * bitcast<f32>(params[1]) * 255.0) / 255.0;
  let out = round(round(b.rgb * 255.0) * (1.0 - coverage) + solid * coverage);
  store(id.xy, vec4<u32>(vec3<u32>(out), 255u));
}
`;

const ENTRY = ['tables', 'blurH', 'blurV', 'composite'] as const;
type Entry = (typeof ENTRY)[number];

interface Shared {
  module: GPUShaderModule;
  pipelines: Map<Entry, Promise<GPUComputePipeline>>;
}

/** A read-only storage buffer filled at creation: no queue write, no wait. */
function filled(device: GPUDevice, words: Uint32Array | Float32Array): GPUBuffer {
  const buffer = device.createBuffer({ label: 'Cascade run params', size: Math.max(16, Math.ceil(words.byteLength / 4) * 4), usage: BufferUsage.STORAGE, mappedAtCreation: true });
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(words.buffer, words.byteOffset, words.byteLength));
  buffer.unmap();
  return buffer;
}

function wordsOf(op: GpuRunOp): Uint32Array {
  if (op.kind === 'tables') return Uint32Array.from(op.tables);
  if (op.kind === 'blur') return Uint32Array.from([(op.weights.length - 1) / 2, op.scale, ...op.weights]);
  const words = new Uint32Array(2);
  words[0] = BLEND_IDS[op.blend] ?? 0;
  new Float32Array(words.buffer, 4, 1)[0] = op.opacity;
  return words;
}

export function createDawnPixelBackend(host: GpuHost): PixelBackend {
  const shared = (device: GPUDevice): Shared => host.cache('cascade.gpuRuns.shared', () => ({
    module: device.createShaderModule({ label: 'Cascade fused image run', code: WGSL }),
    pipelines: new Map<Entry, Promise<GPUComputePipeline>>(),
  }));
  const pipeline = (device: GPUDevice, entry: Entry): Promise<GPUComputePipeline> => {
    const held = shared(device);
    let made = held.pipelines.get(entry);
    if (!made) {
      made = device.createComputePipelineAsync({ label: `Cascade run ${entry}`, layout: 'auto', compute: { module: held.module, entryPoint: entry } });
      held.pipelines.set(entry, made);
    }
    return made;
  };

  return {
    async ensure() { await host.ensure(); },
    async run(head: ImagePixels, layers: readonly ImagePixels[], ops: readonly GpuRunOp[]): Promise<ImagePixels> {
      const device = host.device;
      const { width, height } = head;
      const needed = new Set<Entry>();
      for (const op of ops) {
        if (op.kind === 'tables') needed.add('tables');
        else if (op.kind === 'blur') { needed.add('blurH'); needed.add('blurV'); }
        else needed.add('composite');
      }
      const made = new Map<Entry, GPUComputePipeline>();
      await Promise.all([...needed].map(async (entry) => { made.set(entry, await pipeline(device, entry)); }));

      const textures: GPUTexture[] = [];
      const buffers: GPUBuffer[] = [];
      try {
        // One upload each: the head, then the layers (the only uploads of the run).
        let current = await uploadPixels(device, head, { label: 'Cascade run ping' });
        textures.push(current);
        let other = device.createTexture({ label: 'Cascade run pong', size: [width, height], format: 'rgba8unorm', usage: TextureUsage.COPY_SRC | TextureUsage.TEXTURE_BINDING | TextureUsage.STORAGE_BINDING });
        textures.push(other);
        const uploaded: GPUTexture[] = [];
        for (const layer of layers) {
          const texture = await uploadPixels(device, layer, { label: 'Cascade run layer' });
          textures.push(texture);
          uploaded.push(texture);
        }
        device.pushErrorScope('validation');
        const encoder = device.createCommandEncoder({ label: 'Cascade fused image run' });
        const groups: [number, number] = [Math.ceil(width / 16), Math.ceil(height / 16)];
        const pass = (entry: Entry, from: GPUTexture, to: GPUTexture, params: GPUBuffer, layer?: GPUTexture) => {
          const compute = made.get(entry)!;
          const entries: GPUBindGroupEntry[] = [
            { binding: 0, resource: from.createView() },
            { binding: 1, resource: to.createView() },
            { binding: 2, resource: { buffer: params } },
          ];
          if (layer) entries.push({ binding: 3, resource: layer.createView() });
          const group = device.createBindGroup({ layout: compute.getBindGroupLayout(0), entries });
          const encoded = encoder.beginComputePass({ label: `Cascade run ${entry}` });
          encoded.setPipeline(compute);
          encoded.setBindGroup(0, group);
          encoded.dispatchWorkgroups(groups[0], groups[1]);
          encoded.end();
        };
        for (const op of ops) {
          const params = filled(device, wordsOf(op));
          buffers.push(params);
          if (op.kind === 'tables') { pass('tables', current, other, params); [current, other] = [other, current]; }
          else if (op.kind === 'blur') { pass('blurH', current, other, params); pass('blurV', other, current, params); }
          else { pass('composite', current, other, params, uploaded[op.layer]); [current, other] = [other, current]; }
        }
        device.queue.submit([encoder.finish()]);
        const failure = await device.popErrorScope();
        if (failure) throw new Error(`GPU run validation failed: ${failure.message}`);
        const out = await readTexture(device, current);
        return { width: out.width, height: out.height, data: new Uint8ClampedArray(out.data.buffer, out.data.byteOffset, out.data.byteLength) };
      } finally {
        for (const texture of textures) texture.destroy();
        for (const buffer of buffers) buffer.destroy();
      }
    },
  };
}
