import { describe, expect, it, vi } from 'vitest';
import type { GpuCapability, TextureHandle } from '../packages/contracts/src/index';
import { bypassTextures, holdTexture, isTextureHandle, textureAlive, TextureStore } from '../packages/runtime/src/textures';

function fakeGpu() {
  let lose = () => {};
  const lost = new Promise<void>((resolve) => { lose = resolve; });
  const made: { destroy: ReturnType<typeof vi.fn> }[] = [];
  const device = { lost, createTexture: vi.fn(() => { const texture = { destroy: vi.fn() }; made.push(texture); return texture; }) };
  return { gpu: { device, cache: () => 'cached' } as unknown as GpuCapability, made, lose };
}

function graph() {
  const outputs = new Map<string, unknown>();
  const onLost = vi.fn();
  const store = new TextureStore({ roots: () => outputs.values(), has: (maker) => outputs.has(maker as string), onLost });
  const size = { width: 8, height: 4 };
  const cook = (id: string, gpu: GpuCapability, inputs = {}, spec = size): TextureHandle => {
    if (!outputs.has(id)) outputs.set(id, undefined);
    const running = store.begin(id, id, gpu, inputs);
    const handle = running.gpu.outputTexture!('out', spec);
    outputs.set(id, handle);
    running.end();
    return handle;
  };
  return { outputs, store, cook, onLost };
}

describe('TextureStore', () => {
  it('publishes a new handle for every cook and never writes into the published texture', () => {
    const { gpu, made } = fakeGpu();
    const { cook } = graph();
    const first = cook('a', gpu);
    const second = cook('a', gpu);
    const third = cook('a', gpu);
    expect(second.texture).not.toBe(first.texture);
    expect(third.texture).toBe(first.texture); // recycled
    expect(third).not.toBe(first);
    expect([textureAlive(first), textureAlive(third)]).toEqual([false, true]);
    expect(made).toHaveLength(2);
    expect(JSON.stringify(first)).not.toBe(JSON.stringify(third));
    expect(running(gpu)).toBe('cached');
  });

  it('shares one spare along a chain', () => {
    const { gpu, made } = fakeGpu();
    const { cook } = graph();
    for (let frame = 0; frame < 4; frame++) for (const id of ['a', 'b', 'c']) cook(id, gpu);
    expect(made).toHaveLength(4);
  });

  it('leaves an input alone while its consumer cooks, however often the maker recooks', () => {
    const { gpu } = fakeGpu();
    const { cook, store } = graph();
    const input = cook('a', gpu);
    const consumer = store.begin('b', 'b', gpu, { source: { nested: [input] } });
    const later = [cook('a', gpu), cook('a', gpu), cook('a', gpu)];
    expect(later.some((handle) => handle.texture === input.texture)).toBe(false);
    expect(textureAlive(input)).toBe(true);
    consumer.end();
    expect(textureAlive(input)).toBe(false);
  });

  it('keeps what a branch, a pass-through or an outside reader still holds', () => {
    const { gpu } = fakeGpu();
    const { cook, outputs, store } = graph();
    const input = cook('a', gpu);
    outputs.set('bypassed', input);
    cook('a', gpu);
    expect(textureAlive(input)).toBe(true);
    const release = holdTexture(input);
    outputs.delete('bypassed');
    store.collect();
    expect(textureAlive(input)).toBe(true);
    release();
    store.collect();
    expect(textureAlive(input)).toBe(false);
    expect(() => holdTexture(input)).toThrow(/recycled or freed/);
  });

  it('frees on a size change, on removal and on close', () => {
    const { gpu, made } = fakeGpu();
    const { cook, outputs, store } = graph();
    cook('a', gpu);
    cook('a', gpu, {}, { width: 16, height: 4 });
    expect(made[0]!.destroy).toHaveBeenCalledOnce();
    outputs.delete('a');
    store.collect();
    expect(made[1]!.destroy).toHaveBeenCalledOnce();
    cook('b', gpu);
    outputs.clear();
    store.dispose();
    expect(made.every((texture) => texture.destroy.mock.calls.length === 1)).toBe(true);
    expect(() => store.begin('b', 'b', gpu, {})).toThrow(/closed/);
  });

  it('kills every handle and names its makers when the device is lost', async () => {
    const before = fakeGpu();
    const { cook, onLost, store } = graph();
    const handle = cook('a', before.gpu);
    const running = store.begin('b', 'b', before.gpu, {});
    before.lose();
    await Promise.resolve(); await Promise.resolve();
    expect(onLost).toHaveBeenCalledWith(['a']);
    expect(textureAlive(handle)).toBe(false);
    expect(() => running.gpu.outputTexture!('out', { width: 1, height: 1 })).toThrow(/device was lost/);
    const after = fakeGpu();
    expect(() => store.begin('c', 'c', after.gpu, { source: handle })).toThrow(/cook its source again/);
    const alive = cook('a', after.gpu);
    expect(() => store.begin('c', 'c', fakeGpu().gpu, { source: alive })).toThrow(/another GPU device/);
  });

  it('passes a bypassed node\'s matching texture input through', () => {
    const { gpu } = fakeGpu();
    const { cook } = graph();
    const [a, b] = [cook('a', gpu), cook('b', gpu)];
    const texture = { kind: 'data', type: 'texture' } as const;
    const definition = { inputs: { base: texture, depth: texture }, outputs: { depth: texture, color: texture } };
    expect([...bypassTextures(definition, { base: a, depth: b })]).toEqual([['depth', b], ['color', a]]);
    expect([...bypassTextures(definition, {})]).toEqual([['depth', undefined], ['color', undefined]]);
    expect(isTextureHandle({ ...a })).toBe(false);
  });
});

const running = (gpu: GpuCapability) => new TextureStore({ roots: () => [], has: () => true }).begin('x', 'x', gpu, {}).gpu.cache('k', () => '');
