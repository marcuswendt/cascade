/**
 * A `texture` output in the Viewer: drawn on the Viewer's own zoomable canvas,
 * with its channel, layer and range in the Viewer's bar.
 *
 * Every cook is drawn in place and nothing is read back for it. Two small
 * readbacks wait until the picture rests: the smallest and largest value (two
 * numbers, found on the GPU) and the texel under the pointer. Loaded with the
 * first texture shown, never with the page.
 */
import type { TextureHandle } from '@cascade/contracts';
import { textureAlive, textureDevice } from '../../packages/runtime/src/textures.js';
import {
  channelCount, channelsOf, choiceFor, formatNumber, rangeFor, shownOf, textureProblem,
  type Channel, type Extent,
} from './textureChoices.js';

/** No cook for this long, and no pointer held down, is a picture at rest. */
const REST_MS = 150;
/** At most four pointer readouts a second. */
const READOUT_MS = 250;

/** What the Viewer's `buildZoomableImage` hands over for a texture. */
export interface TextureFrame {
  readonly canvas: HTMLCanvasElement;
  readonly bar: HTMLElement;
  button(text: string, onClick: () => void): HTMLButtonElement;
  arrived(size: { width: number; height: number }): void;
}

const SHADER = `
struct View { channel: u32, layer: u32, count: u32, x: u32, y: u32, lo: f32, hi: f32, unused: f32 }
@group(0) @binding(0) var picture: texture_2d_array<f32>;
@group(0) @binding(1) var<uniform> view: View;
@group(0) @binding(2) var<storage, read_write> result: array<atomic<u32>, 4>;

// Asked of the bits: a shader compiler may assume no float is ever NaN or infinite.
fn finite(v: f32) -> bool { return (bitcast<u32>(v) & 0x7f800000u) != 0x7f800000u; }
fn scaled(v: f32) -> f32 {
  if (!finite(v)) { return select(0.0, 1.0, bitcast<u32>(v) == 0x7f800000u); }
  if (view.hi <= view.lo) { return 0.5; }
  return clamp((v - view.lo) / (view.hi - view.lo), 0.0, 1.0);
}

@vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
@fragment fn paint(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let c = textureLoad(picture, vec2i(at.xy), view.layer, 0);
  if (view.channel > 0u) { return vec4f(vec3f(scaled(c[view.channel - 1u])), 1.0); }
  return vec4f(scaled(c.r), scaled(c.g), select(0.0, scaled(c.b), view.count > 2u), 1.0);
}

// Floats as integers in the same order, so atomics can compare them. Each
// invocation reduces 8 x 8 texels before it touches the shared result.
@compute @workgroup_size(8, 8) fn extent(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(picture);
  let first = select(view.channel - 1u, 0u, view.channel == 0u);
  let last = select(view.channel, min(view.count, 3u), view.channel == 0u);
  var lo = 0xffffffffu;
  var hi = 0u;
  for (var i = 0u; i < 64u; i++) {
    let at = id.xy * 8u + vec2u(i % 8u, i / 8u);
    if (any(at >= size)) { continue; }
    let c = textureLoad(picture, at, view.layer, 0);
    for (var n = first; n < last; n++) {
      if (!finite(c[n])) { continue; }
      let bits = bitcast<u32>(c[n]);
      let key = select(bits | 0x80000000u, ~bits, (bits >> 31u) == 1u);
      lo = min(lo, key);
      hi = max(hi, key);
    }
  }
  if (lo <= hi) { atomicMin(&result[0], lo); atomicMax(&result[1], hi); }
}
@compute @workgroup_size(1) fn pick() {
  let c = textureLoad(picture, vec2u(view.x, view.y), view.layer, 0);
  for (var n = 0u; n < 4u; n++) { atomicStore(&result[n], bitcast<u32>(c[n])); }
}`;

/** One device's pipelines. */
interface Painter {
  readonly view: GPUBuffer;
  readonly draws: GPUBindGroupLayout;
  readonly reads: GPUBindGroupLayout;
  readonly paint: GPURenderPipeline;
  readonly extent: GPUComputePipeline;
  readonly pick: GPUComputePipeline;
}
const painters = new WeakMap<GPUDevice, Painter>();

function painterOf(device: GPUDevice): Painter {
  const known = painters.get(device);
  if (known) return known;
  const label = 'Cascade texture view';
  const module = device.createShaderModule({ label, code: SHADER });
  // Unfilterable, because a 32-bit float texture cannot be sampled any other way.
  const shared = (visibility: number): GPUBindGroupLayoutEntry[] => [
    { binding: 0, visibility, texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' } },
    { binding: 1, visibility, buffer: { type: 'uniform' } },
  ];
  const FRAGMENT = 2, COMPUTE = 4;
  const draws = device.createBindGroupLayout({ label, entries: shared(FRAGMENT) });
  const reads = device.createBindGroupLayout({
    label, entries: [...shared(COMPUTE), { binding: 2, visibility: COMPUTE, buffer: { type: 'storage' } }],
  });
  const compute = (entryPoint: string) => device.createComputePipeline({
    label, layout: device.createPipelineLayout({ bindGroupLayouts: [reads] }), compute: { module, entryPoint },
  });
  const painter: Painter = {
    view: device.createBuffer({ label, size: 32, usage: 0x40 | 0x08 /* UNIFORM | COPY_DST */ }),
    draws,
    reads,
    paint: device.createRenderPipeline({
      label,
      layout: device.createPipelineLayout({ bindGroupLayouts: [draws] }),
      vertex: { module, entryPoint: 'corner' },
      fragment: { module, entryPoint: 'paint', targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }] },
    }),
    extent: compute('extent'),
    pick: compute('pick'),
  };
  painters.set(device, painter);
  return painter;
}

interface Shown { channel: Channel; layer: number; lo?: number; hi?: number; x?: number; y?: number }

function writeView(device: GPUDevice, painter: Painter, handle: TextureHandle, shown: Shown): void {
  const data = new ArrayBuffer(32);
  const channel = ['rgb', 'r', 'g', 'b', 'a'].indexOf(shown.channel);
  new Uint32Array(data, 0, 5).set([channel, shown.layer, channelCount(handle.format), shown.x ?? 0, shown.y ?? 0]);
  new Float32Array(data, 20, 2).set([shown.lo ?? 0, shown.hi ?? 1]);
  device.queue.writeBuffer(painter.view, 0, data);
}

const common = (painter: Painter, handle: TextureHandle): GPUBindGroupEntry[] => [
  { binding: 0, resource: (handle.texture as GPUTexture).createView({ dimension: '2d-array', baseMipLevel: 0, mipLevelCount: 1 }) },
  { binding: 1, resource: { buffer: painter.view } },
];

function draw(context: GPUCanvasContext, device: GPUDevice, handle: TextureHandle, shown: Shown): void {
  const painter = painterOf(device);
  writeView(device, painter, handle, shown);
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
  });
  pass.setPipeline(painter.paint);
  pass.setBindGroup(0, device.createBindGroup({ layout: painter.draws, entries: common(painter, handle) }));
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

/** Run one of the two reading shaders and bring back its 16 bytes. The texture is only used before this returns. */
async function read(device: GPUDevice, handle: TextureHandle, shown: Shown, what: 'extent' | 'pick'): Promise<Uint32Array> {
  const painter = painterOf(device);
  writeView(device, painter, handle, shown);
  const result = device.createBuffer({ size: 16, usage: 0x80 | 0x04 | 0x08 /* STORAGE | COPY_SRC | COPY_DST */ });
  const staging = device.createBuffer({ size: 16, usage: 0x01 | 0x08 /* MAP_READ | COPY_DST */ });
  try {
    device.queue.writeBuffer(result, 0, new Uint32Array([0xffffffff, 0, 0, 0]));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(painter[what]);
    pass.setBindGroup(0, device.createBindGroup({
      layout: painter.reads, entries: [...common(painter, handle), { binding: 2, resource: { buffer: result } }],
    }));
    if (what === 'pick') pass.dispatchWorkgroups(1);
    else pass.dispatchWorkgroups(Math.ceil(handle.width / 64), Math.ceil(handle.height / 64));
    pass.end();
    encoder.copyBufferToBuffer(result, 0, staging, 0, 16);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(1 /* READ */);
    return new Uint32Array(staging.getMappedRange().slice(0));
  } finally {
    result.destroy();
    staging.destroy();
  }
}

async function measure(device: GPUDevice, handle: TextureHandle, shown: Shown): Promise<Extent> {
  const keys = await read(device, handle, shown, 'extent');
  if (keys[0] > keys[1]) return null;
  const floats = new Float32Array(Uint32Array.of(...[keys[0], keys[1]].map((key) => (key >>> 31 ? key ^ 0x80000000 : ~key))).buffer);
  return { lo: floats[0], hi: floats[1] };
}

interface ViewedNode { readonly id: string; readonly cookState: string }
interface ViewedPort { readonly name: string; readonly value: unknown }

export class TextureView {
  private key = '';
  private frame: TextureFrame | null = null;
  private context: GPUCanvasContext | null = null;
  private configured: GPUDevice | null = null;
  private message: HTMLElement | null = null;
  private handle: TextureHandle | null = null;
  private painted = 0;
  /** The values of the channel and layer named by `of`, as they were in `from`. */
  private extent: { of: string; from: TextureHandle; value: Extent } | null = null;
  private measuring = '';
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private readoutTimer: ReturnType<typeof setTimeout> | undefined;
  private pointer: { x: number; y: number } | null = null;
  private held = false;
  /** Bar parts that change after they were made. */
  private bar: { format: string; sync(): void; range: HTMLElement; readout: HTMLElement } | null = null;
  private readonly press = (): void => { this.held = true; };
  private readonly lift = (): void => { this.held = false; };

  constructor(private readonly container: HTMLElement, private readonly build: (wrapper: HTMLElement) => TextureFrame) {
    document.addEventListener('pointerdown', this.press, true);
    for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, this.lift, true);
  }

  dispose(): void {
    this.leave();
    document.removeEventListener('pointerdown', this.press, true);
    for (const end of ['pointerup', 'pointercancel']) document.removeEventListener(end, this.lift, true);
  }

  /** Draw what the output holds now. Costs nothing when that is already on screen. */
  show(node: ViewedNode, port: ViewedPort): void {
    const problem = textureProblem(port.value, node.cookState);
    if (problem) return this.say(problem);
    const handle = port.value as TextureHandle;
    const key = `${node.id}:${port.name}`;
    if (!this.frame || this.key !== key || !this.container.contains(this.frame.canvas)) this.mount(key);
    const signature = `${handle.format}:${handle.layers}`;
    if (this.bar?.format !== signature) this.fillBar(handle, signature);
    if (this.handle === handle) return;
    this.handle = handle;
    this.painted = performance.now();
    this.bar!.readout.textContent = '';
    this.paint();
  }

  private say(text: string): void {
    if (this.message?.textContent === text && this.container.contains(this.message)) return;
    this.leave();
    this.container.innerHTML = '';
    this.message = document.createElement('div');
    this.message.className = 'empty-viewer';
    const line = document.createElement('p');
    line.textContent = text;
    this.message.appendChild(line);
    this.container.appendChild(this.message);
  }

  private leave(): void {
    clearTimeout(this.restTimer);
    clearTimeout(this.readoutTimer);
    this.restTimer = this.readoutTimer = undefined;
    this.frame = this.context = this.configured = this.handle = this.extent = this.bar = this.pointer = this.message = null;
    this.measuring = '';
  }

  private mount(key: string): void {
    this.leave();
    this.key = key;
    this.container.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'image-viewer';
    wrapper.style.background = 'var(--surface-void)';
    this.container.appendChild(wrapper);
    this.frame = this.build(wrapper);
    this.frame.bar.style.flexWrap = 'wrap';
    this.frame.bar.style.background = 'var(--surface-void)'; // a texture is any colour, and this bar holds numbers to read
    this.frame.bar.style.marginRight = '8px';
    // Two quick clicks on the bar are two choices, not the picture's double-click to fit.
    this.frame.bar.addEventListener('dblclick', (event) => event.stopPropagation());
    this.context = this.frame.canvas.getContext('webgpu');
    const point = (event: PointerEvent): void => {
      if ((event.target as HTMLElement).closest('button, select')) return;
      this.pointer = { x: event.clientX, y: event.clientY };
      this.readSoon();
    };
    wrapper.addEventListener('pointermove', point);
    wrapper.addEventListener('pointerdown', point);
    wrapper.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'touch') return; // a tap's values stay to be read
      this.pointer = null;
      if (this.bar) this.bar.readout.textContent = '';
    });
  }

  /** The channel, layer and range controls, after the Viewer's own Fit and 1:1. */
  private fillBar(handle: TextureHandle, format: string): void {
    const { bar, button } = this.frame!;
    for (const old of bar.querySelectorAll('[data-texture]')) old.remove();
    const choice = choiceFor(this.key);
    const states: (() => void)[] = [];
    const own = <T extends HTMLElement>(element: T): T => {
      element.dataset.texture = '';
      bar.appendChild(element);
      return element;
    };
    const option = (text: string, title: string, on: () => boolean, pick: () => void): void => {
      const made = own(button(text, () => { pick(); this.chosen(); }));
      made.title = title;
      states.push(() => {
        made.setAttribute('aria-pressed', String(on()));
        made.style.color = on() ? 'var(--text-bright)' : 'var(--text-tertiary)';
        made.style.background = on() ? 'var(--surface-input)' : 'none';
      });
    };

    const channels = channelsOf(handle.format);
    if (channels.length > 1) for (const channel of channels) {
      const name = channel.toUpperCase();
      option(name, channel === 'rgb' ? 'Show the colour channels' : `Show ${name} as grey`,
        () => shownOf(choice, handle).channel === channel, () => { choice.channel = channel; });
    }
    if (handle.layers > 1) {
      const layer = own(document.createElement('select'));
      layer.setAttribute('aria-label', 'Layer');
      layer.style.cssText =
        'background:none;border:1px solid var(--border);border-radius:3px;color:var(--text-bright);font-size:10px;padding:1px 2px;cursor:pointer;';
      for (let index = 0; index < handle.layers; index++) layer.add(new Option(`Layer ${index + 1} of ${handle.layers}`, String(index)));
      layer.addEventListener('change', () => { choice.layer = Number(layer.value); this.chosen(); });
      layer.addEventListener('keydown', (event) => event.stopPropagation()); // the picture's arrow keys
      states.push(() => { layer.value = String(shownOf(choice, handle).layer); });
    }
    const range = () => rangeFor(choice, handle.format, this.extentOf(this.shown(handle))?.value ?? null);
    option('Auto', 'From the smallest to the largest value', () => range() === 'auto', () => { choice.range = 'auto'; });
    option('0 to 1', 'Black at 0, white at 1', () => range() === 'unit', () => { choice.range = 'unit'; });
    const numbers = own(document.createElement('span'));
    numbers.title = 'Smallest and largest value';
    // A line of its own, kept when empty and never wider than the controls, so reading values moves nothing.
    const readout = own(document.createElement('span'));
    readout.style.cssText = 'width:0;min-width:100%;min-height:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    for (const text of [numbers, readout]) text.style.fontVariantNumeric = 'tabular-nums';
    numbers.dataset.texture = 'range';
    readout.dataset.texture = 'readout';
    this.bar = { format, range: numbers, readout, sync: () => { for (const state of states) state(); } };
    this.bar.sync();
  }

  private shown(handle: TextureHandle): { channel: Channel; layer: number } {
    return shownOf(choiceFor(this.key), handle);
  }

  private extentOf({ channel, layer }: { channel: Channel; layer: number }) {
    return this.extent?.of === `${channel}:${layer}` ? this.extent : null;
  }

  private chosen(): void {
    this.bar?.sync();
    this.paint();
  }

  private paint(): void {
    const { frame, context, handle } = this;
    if (!frame || !handle || !textureAlive(handle)) return;
    const size = { width: handle.width, height: handle.height };
    if (!context) return frame.arrived(size);
    const device = textureDevice(handle) as unknown as GPUDevice;
    const shown = this.shown(handle);
    const extent = this.extentOf(shown);
    // Nothing is known of this channel yet: measure before drawing, so it does not flash in a wrong range.
    if (!extent) return void this.measure();
    const { canvas } = frame;
    if (canvas.width !== size.width) canvas.width = size.width;
    if (canvas.height !== size.height) canvas.height = size.height;
    if (this.configured !== device) {
      context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
      this.configured = device;
    }
    const auto = rangeFor(choiceFor(this.key), handle.format, extent.value) === 'auto' && extent.value;
    draw(context, device, handle, { ...shown, ...(auto || { lo: 0, hi: 1 }) });
    frame.arrived(size);
    if (extent.from !== handle) this.restSoon();
  }

  private atRest(): boolean {
    return !this.held && performance.now() - this.painted >= REST_MS;
  }

  private restSoon(): void {
    this.restTimer ??= setTimeout(() => {
      this.restTimer = undefined;
      if (this.atRest()) void this.measure();
      else this.restSoon();
    }, REST_MS);
  }

  private async measure(): Promise<void> {
    const { handle, frame } = this;
    if (!handle || !frame || !textureAlive(handle)) return;
    const shown = this.shown(handle);
    const of = `${shown.channel}:${shown.layer}`;
    if (this.measuring === of) return;
    this.measuring = of;
    let value: Extent = null;
    try {
      value = await measure(textureDevice(handle) as unknown as GPUDevice, handle, shown);
    } catch { /* The device was lost: its maker cooks again, and that texture is measured. */ }
    if (this.frame !== frame || this.measuring !== of) return;
    this.measuring = '';
    this.extent = { of, from: handle, value };
    this.bar!.range.textContent = value ? `${formatNumber(value.lo)} to ${formatNumber(value.hi)}` : 'no finite values';
    this.bar!.sync();
    this.paint();
    if (this.pointer) this.readSoon();
  }

  private readSoon(): void {
    if (!this.context) return;
    this.readoutTimer ??= setTimeout(async () => {
      this.readoutTimer = undefined;
      const { handle, frame, pointer } = this;
      if (!handle || !frame || !pointer) return;
      if (!this.atRest()) return this.readSoon();
      if (!textureAlive(handle)) return;
      const box = frame.canvas.getBoundingClientRect();
      const x = Math.floor(((pointer.x - box.left) / box.width) * handle.width);
      const y = Math.floor(((pointer.y - box.top) / box.height) * handle.height);
      const readout = this.bar!.readout;
      if (!(x >= 0 && y >= 0 && x < handle.width && y < handle.height)) {
        readout.textContent = '';
        return;
      }
      const bits = await read(textureDevice(handle) as unknown as GPUDevice, handle, { ...this.shown(handle), x, y }, 'pick').catch(() => null);
      if (!bits || this.handle !== handle || this.bar?.readout !== readout || !this.pointer) return;
      const values = [...new Float32Array(bits.buffer)].slice(0, channelCount(handle.format));
      readout.textContent = `${x}, ${y}: ${values.map((value, index) => `${'RGBA'[index]} ${formatNumber(value)}`).join('  ')}`;
      readout.title = readout.textContent;
    }, READOUT_MS);
  }
}
