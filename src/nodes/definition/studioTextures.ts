/**
 * Pictures Studio keeps on the GPU: the textures behind `assets.keepTexture`.
 *
 * A node draws into one texture again and again (`renderTarget`), so its
 * picture is copied into one of these before the node may go on. Nothing here
 * waits for pixels unless a reader asks (`read`). Loaded with the first GPU
 * picture, never with the page.
 */
import { readTexture, TextureUsage } from '../../../server/src/runtime/gpu.js';
import type { KeptSurface } from './studioImages.js';

/** Released textures held for the next cook; a steady drag needs one. */
const SPARE = 2;
const NEEDED = TextureUsage.COPY_SRC | TextureUsage.COPY_DST | TextureUsage.TEXTURE_BINDING;

/** Texel for texel, premultiplied: what the compositor does with an <img> of the same bytes. */
const SHADER = `
@group(0) @binding(0) var picture: texture_2d<f32>;
@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
@fragment fn paint(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let c = textureLoad(picture, vec2i(at.xy), 0);
  return vec4f(c.rgb * c.a, c.a);
}`;

interface DeviceStore {
  readonly spare: GPUTexture[];
  lost: boolean;
  /** The GPU work of the picture before: a cook waits for it, so frames never queue up behind the pointer. */
  before: Promise<unknown>;
  pipeline?: GPURenderPipeline;
}

const stores = new WeakMap<GPUDevice, DeviceStore>();
const configured = new WeakMap<HTMLCanvasElement, GPUDevice>();

function storeOf(device: GPUDevice): DeviceStore {
  let store = stores.get(device);
  if (!store) {
    const made: DeviceStore = store = { spare: [], lost: false, before: Promise.resolve() };
    void device.lost?.then(() => { made.lost = true; made.spare.length = 0; });
    stores.set(device, store);
  }
  return store;
}

function present(device: GPUDevice, store: DeviceStore, texture: GPUTexture, canvas: HTMLCanvasElement): void {
  const context = canvas.getContext('webgpu');
  if (!context || store.lost) return;
  const format = navigator.gpu.getPreferredCanvasFormat();
  if (canvas.width !== texture.width) canvas.width = texture.width;
  if (canvas.height !== texture.height) canvas.height = texture.height;
  if (configured.get(canvas) !== device) {
    context.configure({ device, format, alphaMode: 'premultiplied' });
    configured.set(canvas, device);
  }
  if (!store.pipeline) {
    const module = device.createShaderModule({ label: 'Cascade picture', code: SHADER });
    store.pipeline = device.createRenderPipeline({
      label: 'Cascade picture', layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] },
    });
  }
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
  });
  pass.setPipeline(store.pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: store.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: texture.createView() }],
  }));
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

/** Copy a node's texture into the page's keeping, or null when only a readback will do. */
export async function keepOnGpu(device: GPUDevice, source: GPUTexture): Promise<KeptSurface | null> {
  const store = storeOf(device);
  if (store.lost || source.format !== 'rgba8unorm' || source.dimension !== '2d' || source.depthOrArrayLayers !== 1
    || source.sampleCount !== 1 || !(source.usage & TextureUsage.COPY_SRC)) return null;
  const { width, height } = source;
  const fits = store.spare.findIndex((texture) => texture.width === width && texture.height === height);
  const texture = fits >= 0 ? store.spare.splice(fits, 1)[0] : device.createTexture({
    label: 'Cascade kept picture', size: [width, height], format: 'rgba8unorm', usage: NEEDED,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToTexture({ texture: source }, { texture }, [width, height]);
  device.queue.submit([encoder.finish()]);
  const { before } = store;
  store.before = device.queue.onSubmittedWorkDone().catch(() => {});
  await before;

  let released = false;
  let pending = 0;
  const recycle = () => {
    if (!released || pending || store.lost) return;
    store.spare.push(texture);
    if (store.spare.length > SPARE) store.spare.shift()!.destroy();
  };
  return {
    width,
    height,
    async read() {
      if (released) throw new Error('This picture is no longer held on the GPU');
      pending++;
      try {
        const { data } = await readTexture(device, texture);
        return { width, height, data: new Uint8ClampedArray(data.buffer) };
      } finally {
        pending--;
        recycle();
      }
    },
    url() {
      // A canvas drawn in this task can be encoded in this task, with no mapAsync to wait for.
      const canvas = document.createElement('canvas');
      present(device, store, texture, canvas);
      return canvas.toDataURL('image/png');
    },
    present: (canvas) => present(device, store, texture, canvas),
    release() {
      if (released) return;
      released = true;
      recycle();
    },
  };
}
