/**
 * GPU run fusion without a GPU: the planner's chains, the runtime hook with a
 * fake backend (same pixels as the unfused cook, absorbed nodes still emit
 * their events), the fall-back to the host kernels, and Composite eligibility.
 * The native side is tests/gpu-runs-native.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { AssetCapability, ImagePixels } from '../packages/contracts/src/index.js';
import { createBrowserRuntimeHost } from '../packages/runtime/src/browser.js';
import { createRuntime } from '../packages/runtime/src/index.js';
import { planGpuRuns, type GpuRunConnection, type GpuRunNode, type GpuRuns } from '../packages/runtime/src/gpuRuns.js';
import { blurTaps, createGpuRuns, opaqueSliced, type GpuRunOp, type PixelBackend } from '../packages/runtime/src/builtins/image/gpuRuns.js';

const node = (id: string, moduleId = 'cascade.image.Levels', extra: Partial<GpuRunNode> = {}): GpuRunNode => ({ id, moduleId, props: {}, ...extra });
const edge = (from: string, to: string, input = 'image'): GpuRunConnection => ({ kind: 'data', source: { nodeId: from, outputName: 'image' }, target: { nodeId: to, inputName: input } });
const everything: GpuRuns = { keep: new Set(), join: () => 'image', cook: async () => {} };
const plan = (nodes: GpuRunNode[], connections: GpuRunConnection[], over: { keep?: string[]; blocked?: string[]; gpuRuns?: GpuRuns } = {}) =>
  planGpuRuns({
    ordered: nodes, connections, blocked: new Set(over.blocked ?? []), readsBundle: () => false,
    gpuRuns: over.gpuRuns ?? { ...everything, keep: new Set(over.keep ?? []) },
  });
const runs = (p: ReturnType<typeof plan>) => [...p.tails].map(([tail, members]) => [...members.map((m) => m.nodeId)].join('>') + `@${tail}`);

describe('planGpuRuns', () => {
  it('chains consecutive nodes into one run with the last as tail', () => {
    const p = plan([node('a'), node('b'), node('c'), node('d')], [edge('a', 'b'), edge('b', 'c'), edge('c', 'd')]);
    expect(runs(p)).toEqual(['a>b>c>d@d']);
    expect([...p.absorbed]).toEqual(['a', 'b', 'c']);
  });
  it('refuses a fan-out: an output with two connections is not absorbed', () => {
    const p = plan([node('a'), node('b'), node('c'), node('d')], [edge('a', 'b'), edge('b', 'c'), edge('b', 'd')]);
    expect(runs(p)).toEqual(['a>b@b']);
  });
  it('honours keep: a kept node is never absorbed or mid-run', () => {
    const p = plan([node('a'), node('b'), node('c'), node('d')], [edge('a', 'b'), edge('b', 'c'), edge('c', 'd')], { keep: ['b'] });
    expect(runs(p)).toEqual(['c>d@d']);
  });
  it('leaves out nodes the cache plan or a parent owns', () => {
    const connections = [edge('a', 'b'), edge('b', 'c'), edge('c', 'd')];
    expect(runs(plan([node('a'), node('b'), node('c'), node('d')], connections, { blocked: ['c'] }))).toEqual(['a>b@b']);
    expect(runs(plan([node('a'), node('b', 'cascade.image.Levels', { parent: 'sub' }), node('c'), node('d')], connections))).toEqual(['c>d@d']);
  });
  it('only links through the chain input', () => {
    const join = (moduleId: string) => (moduleId.endsWith('Composite') ? 'image1' : 'image');
    const gpuRuns = { ...everything, join };
    const nodes = [node('a'), node('b', 'cascade.image.Composite')];
    expect(runs(plan(nodes, [edge('a', 'b', 'image2')], { gpuRuns }))).toEqual([]);
    expect(runs(plan(nodes, [edge('a', 'b', 'image1')], { gpuRuns }))).toEqual(['a>b@b']);
  });
  it('absorbs a drawable source only when the host says so and it feeds nothing else', () => {
    const join = (moduleId: string) => (moduleId.endsWith('Composite') ? 'image1' : moduleId.endsWith('Mask') ? undefined : 'image');
    const nodes = [node('a'), node('m', 'cascade.image.Mask'), node('b', 'cascade.image.Composite')];
    const connections = [edge('a', 'b', 'image1'), edge('m', 'b', 'image2')];
    expect([...plan(nodes, connections, { gpuRuns: { ...everything, join } }).absorbed]).toEqual(['a']);
    const drawing = { ...everything, join, drawsLayer: () => true };
    const p = plan(nodes, connections, { gpuRuns: drawing });
    expect([...p.absorbed].sort()).toEqual(['a', 'm']);
    expect(p.tails.get('b')![1]!.drawn).toEqual({ image2: { nodeId: 'm', moduleId: 'cascade.image.Mask', props: {} } });
    expect([...plan([...nodes, node('x')], [...connections, edge('m', 'x')], { gpuRuns: drawing }).absorbed]).toEqual(['a']);
    expect([...plan(nodes, connections, { gpuRuns: { ...drawing, keep: new Set(['m']) } }).absorbed]).toEqual(['a']);
  });
});

describe('blur taps', () => {
  it('are libvips integer taps: half-width where the Gaussian drops below 0.2, weights rint(20 g)', () => {
    const { weights, scale } = blurTaps(2);
    // sigma 2: exp(-x^2/8) first drops below 0.2 at x = 4, so the half-width is 3.
    expect(weights).toHaveLength(7);
    expect(scale).toBe(weights.reduce((a, b) => a + b, 0));
    expect(weights[3]).toBe(20);
    expect(weights).toEqual([...weights].reverse());
  });
});

// ------------------------------------------------------------ the runtime

function image(width: number, height: number, seed: number, alpha = 255): ImagePixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (i * 7 + seed * 31) & 255; data[i + 1] = (i * 13 + seed * 17) & 255; data[i + 2] = (i * 3 + seed * 91) & 255; data[i + 3] = alpha;
  }
  return { width, height, data };
}

function setup(sources: Record<string, ImagePixels>) {
  const kept = new Map<string, ImagePixels>(Object.entries(sources));
  let sequence = 0;
  const assets: AssetCapability = {
    async read() { throw new Error('no bytes: sources are pixels'); },
    async write(_d, metadata) { return { path: `.generated/${metadata.suggestedName}`, mediaType: metadata.mediaType }; },
    async keepImage(pixels, metadata) { const name = `.kept/${++sequence}-${metadata.suggestedName}`; kept.set(name, pixels); return { path: name, mediaType: 'image/png' }; },
    imagePixels: (ref) => kept.get(ref.path),
    async list() { return []; },
  };
  const cook = async (nodes: unknown[], connections: unknown[], gpuRuns?: GpuRuns, concurrency = 1) => {
    const runtime = createRuntime({ host: createBrowserRuntimeHost({ modules: { resolve: async () => null }, assets }), ...(gpuRuns ? { gpuRuns } : {}), concurrency });
    const graph = await runtime.load({ version: '0.2', nodes, connections } as never);
    const events: string[] = [];
    graph.subscribe((event) => { if (event.type === 'node:start' || event.type === 'node:complete') events.push(`${event.type}:${event.nodeId}`); });
    const result = await graph.run();
    expect(result.status, JSON.stringify(result)).toBe('completed');
    const out = (id: string) => {
      const ref = graph.getOutput(id, 'image') as { path: string } | undefined;
      return ref ? kept.get(ref.path) : undefined;
    };
    const finish = async () => { await graph.dispose(); await runtime.dispose(); };
    return { out, events, finish };
  };
  return { cook };
}

const link = (from: string, to: string, input = 'image') => [[from, 0, 'image'], [to, 0, input]];
const source = (id: string, file: string) => ({ id, module: 'cascade.image.Image', position: [0, 0], props: { file } });
const levels = (id: string, props: Record<string, unknown> = {}) => ({ id, module: 'cascade.image.Levels', position: [0, 0], props: { inBlack: 0.1, inWhite: 0.9, gamma: 1.3, ...props } });
const invert = (id: string) => ({ id, module: 'cascade.image.Invert', position: [0, 0], props: {} });
const curves = (id: string) => ({ id, module: 'cascade.image.Curves', position: [0, 0], props: { master: [[0, 0.1], [0.5, 0.4], [1, 0.9]] } });

/** A backend that applies the tables on the CPU and counts what it is asked. */
function fakeBackend() {
  const calls: { layers: number; ops: GpuRunOp[] }[] = [];
  let ensured = 0;
  const backend: PixelBackend = {
    async ensure() { ensured++; },
    async run(head, layers, ops) {
      calls.push({ layers: layers.length, ops: [...ops] });
      const data = new Uint8ClampedArray(head.data);
      for (const op of ops) {
        if (op.kind !== 'tables') throw new Error('fake backend only does tables');
        for (let i = 0; i < data.length; i++) data[i] = op.tables[(i & 3) * 256 + data[i]!]!;
      }
      return { width: head.width, height: head.height, data };
    },
  };
  return { backend, calls, ensured: () => ensured };
}

const chain = [source('src', 'a.png'), levels('l1'), invert('inv'), curves('cur'), levels('l2', { channel: 'g' })];
const wires = [link('src', 'l1'), link('l1', 'inv'), link('inv', 'cur'), link('cur', 'l2')];

describe('the runtime with a fused run', () => {
  const head = image(16, 12, 1);
  it('cooks a chain through one backend call and matches the unfused pixels; absorbed nodes still emit', async () => {
    const reference = await setup({ 'a.png': head }).cook(chain, wires);
    const fake = fakeBackend();
    const fused = await setup({ 'a.png': head }).cook(chain, wires, createGpuRuns({ backend: fake.backend, keep: new Set(['src']) }));
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.ops).toHaveLength(4);
    expect(Buffer.from(fused.out('l2')!.data)).toEqual(Buffer.from(reference.out('l2')!.data));
    // Absorbed nodes emit start and complete, in order, and hold no output of their own.
    expect(fused.events).toEqual(reference.events);
    expect(fused.out('l1')).toBeUndefined();
    expect(fused.out('inv')).toBeUndefined();
    await reference.finish(); await fused.finish();
  });
  it('is the same with concurrency 2', async () => {
    const reference = await setup({ 'a.png': head }).cook(chain, wires);
    const fake = fakeBackend();
    const fused = await setup({ 'a.png': head }).cook(chain, wires, createGpuRuns({ backend: fake.backend, keep: new Set(['src']) }), 2);
    expect(Buffer.from(fused.out('l2')!.data)).toEqual(Buffer.from(reference.out('l2')!.data));
    expect(fused.events).toEqual(reference.events);
    await reference.finish(); await fused.finish();
  });
  it('does not fuse a kept node: it keeps its output', async () => {
    const fake = fakeBackend();
    const fused = await setup({ 'a.png': head }).cook(chain, wires, createGpuRuns({ backend: fake.backend, keep: new Set(['src', 'inv']) }));
    expect(fused.out('inv')).toBeDefined();
    await fused.finish();
  });
  it('falls back to the host kernels with no backend, with Blur and Composite in the run', async () => {
    const layer = image(16, 12, 5, 180);
    const nodes = [source('src', 'a.png'), source('top', 'b.png'), levels('l1'),
      { id: 'blur', module: 'cascade.image.Blur', position: [0, 0], props: { method: 'gaussian', radius: 6 } },
      { id: 'mix', module: 'cascade.image.Composite', position: [0, 0], props: { blendMode: 'multiply', fitMode: 'fill', opacity: 0.8 } },
      invert('inv')];
    const connections = [link('src', 'l1'), link('l1', 'blur'), link('blur', 'mix', 'image1'), link('top', 'mix', 'image2'), link('mix', 'inv')];
    const reference = await setup({ 'a.png': head, 'b.png': layer }).cook(nodes, connections);
    const reasons: string[] = [];
    const fallback = await setup({ 'a.png': head, 'b.png': layer }).cook(nodes, connections, createGpuRuns({ backend: null, keep: new Set(['src', 'top']), onFallback: (reason) => reasons.push(reason) }));
    expect(Buffer.from(fallback.out('inv')!.data)).toEqual(Buffer.from(reference.out('inv')!.data));
    expect(fallback.out('blur')).toBeUndefined();
    await reference.finish(); await fallback.finish();
  });
  it('absorbs a shape Mask that only feeds a Composite layer and draws the same bytes', async () => {
    const mask = (id: string, mode: string, extra: object = {}) => ({ id, module: 'cascade.image.Mask', position: [0, 0], props: { mode, shape: [0.2, 0.15, 0.5, 0.6], size: [16, 12], ...extra } });
    const mix = (id: string) => ({ id, module: 'cascade.image.Composite', position: [0, 0], props: { blendMode: 'screen', fitMode: 'fill', opacity: 0.7 } });
    const nodes = [source('src', 'a.png'), levels('l1'), mask('m1', 'ellipse'), mix('c1'), mask('m2', 'rect', { invert: true }), mix('c2'), mask('m3', 'rect', { feather: 2 }), mix('c3')];
    const connections = [link('src', 'l1'), link('l1', 'c1', 'image1'), link('m1', 'c1', 'image2'), link('c1', 'c2', 'image1'), link('m2', 'c2', 'image2'),
      link('c2', 'c3', 'image1'), link('m3', 'c3', 'image2')];
    const reference = await setup({ 'a.png': head }).cook(nodes, connections);
    const fused = await setup({ 'a.png': head }).cook(nodes, connections, createGpuRuns({ backend: null, keep: new Set(['src']) }));
    expect(Buffer.from(fused.out('c3')!.data)).toEqual(Buffer.from(reference.out('c3')!.data));
    expect(fused.events).toEqual(reference.events);
    // Drawn inside the run: no output of their own. The feathered one is not a plain shape, so it cooks.
    expect(fused.out('m1')).toBeUndefined();
    expect(fused.out('m2')).toBeUndefined();
    expect(fused.out('m3')).toBeDefined();
    await reference.finish(); await fused.finish();
  });
  it('runs a Blur step on the kernels when the base is not opaque, and says why', async () => {
    const translucent = image(16, 12, 3, 200);
    const nodes = [source('src', 'a.png'), levels('l1'),
      { id: 'blur', module: 'cascade.image.Blur', position: [0, 0], props: { method: 'gaussian', radius: 6 } }, invert('inv')];
    const connections = [link('src', 'l1'), link('l1', 'blur'), link('blur', 'inv')];
    const reference = await setup({ 'a.png': translucent }).cook(nodes, connections);
    const fake = fakeBackend();
    const reasons: string[] = [];
    const fused = await setup({ 'a.png': translucent }).cook(nodes, connections, createGpuRuns({ backend: fake.backend, keep: new Set(['src']), onFallback: (reason) => reasons.push(reason) }));
    expect(reasons).toEqual([expect.stringContaining('non-opaque')]);
    expect(fake.calls.map((c) => c.ops.length)).toEqual([1, 1]);
    expect(Buffer.from(fused.out('inv')!.data)).toEqual(Buffer.from(reference.out('inv')!.data));
    await reference.finish(); await fused.finish();
  });
});

describe('Composite eligibility', () => {
  const runs = createGpuRuns({ backend: null });
  const good = { blendMode: 'multiply', fitMode: 'fill', place: [0, 0], placeScale: 1 };
  const wired = new Set(['image1', 'image2']);
  it('takes an unmasked, unplaced fill or stretch layer in a checked blend', () => {
    expect(runs.join('cascade.image.Composite', good, wired)).toBe('image1');
    expect(runs.join('cascade.image.Composite', { ...good, fitMode: 'stretch', blendMode: 'linear-dodge' }, wired)).toBe('image1');
  });
  it('refuses a mask, a missing layer, placement, fit mode and unchecked blends', () => {
    const join = (props: object, w = wired) => runs.join('cascade.image.Composite', { ...good, ...props }, w);
    expect(join({}, new Set(['image1', 'image2', 'mask']))).toBeUndefined();
    expect(join({}, new Set(['image1']))).toBeUndefined();
    expect(join({ place: [4, 0] })).toBeUndefined();
    expect(join({ placeScale: 2 })).toBeUndefined();
    expect(join({ fitMode: 'fit' })).toBeUndefined();
    expect(join({ blendMode: 'soft-light' })).toBeUndefined();
  });
  it('joins Blur only with a sigma, and never Resize, Transform or Crop', () => {
    expect(runs.join('cascade.image.Blur', { method: 'gaussian', radius: 6, wrapEdges: false }, wired)).toBe('image');
    expect(runs.join('cascade.image.Blur', { method: 'gaussian', radius: 6, wrapEdges: true }, wired)).toBeUndefined();
    for (const name of ['Resize', 'Transform', 'Crop']) expect(runs.join(`cascade.image.${name}`, {}, wired)).toBeUndefined();
  });
});

describe('opaqueSliced', () => {
  it('sees one translucent pixel anywhere', async () => {
    const pixels = image(8, 8, 1);
    expect(await opaqueSliced(pixels)).toBe(true);
    pixels.data[63 * 4 + 3] = 254;
    expect(await opaqueSliced(pixels)).toBe(false);
  });
});
