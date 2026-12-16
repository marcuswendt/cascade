import assert from 'node:assert/strict';
import type { NodeDefinition, TextureHandle } from '@cascade/contracts';
import { createNodeRuntimeHost } from '../../packages/runtime/src/node';
import { createRuntime } from '../../packages/runtime/src/runtime';
import { textureAlive } from '../../packages/runtime/src/textures';
import { outputTexture, BufferUsage, TextureUsage } from '../../server/src/runtime/gpu';
import { createDawnGpuHost } from '../../src/cli/headlessGpu';

// Executed in a child with a hard timeout, as dawn-render.ts. One node makes a two-layer rgba16float texture
// with values no 8-bit picture holds; two others read it, and only an edited one cooks again.
const texture = { kind: 'data', type: 'texture' } as const;
const WIDTH = 65, HEIGHT = 3;

const maker = { apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], outputs: { color: texture } } as const satisfies NodeDefinition;
const scale = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], inputs: { source: texture }, outputs: { color: texture },
  props: { gain: { type: 'float', default: 1 } },
} as const satisfies NodeDefinition;

const MAKE = `
@group(0) @binding(0) var made: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) at: vec3u) {
  textureStore(made, at.xy, at.z, vec4f(-0.5, 2.5, f32(at.x), f32(at.z + 1u) * 100.0));
}`;
const SCALE = `
@group(0) @binding(0) var source: texture_2d_array<f32>;
@group(0) @binding(1) var made: texture_storage_2d<rgba32float, write>;
@group(0) @binding(2) var<uniform> gain: vec4f;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) at: vec3u) {
  let first = textureLoad(source, at.xy, 0, 0);
  textureStore(made, at.xy, vec4f(first.xyz * gain.x, textureLoad(source, at.xy, 1, 0).w));
}`;

const cooks: string[] = [];
const compute = (device: GPUDevice, code: string) => device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }) } });
function dispatch(device: GPUDevice, pipeline: GPUComputePipeline, resources: GPUBindingResource[], layers = 1) {
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: resources.map((resource, binding) => ({ binding, resource })) }));
  pass.dispatchWorkgroups(WIDTH, HEIGHT, layers);
  pass.end();
  device.queue.submit([encoder.finish()]);
}
const make = async (context: any) => {
  cooks.push(context.nodeId);
  const { device, cache } = context.capabilities.gpu;
  const made = outputTexture(context, 'color', { width: WIDTH, height: HEIGHT, layers: 2, usage: TextureUsage.STORAGE_BINDING });
  dispatch(device, cache('pipeline', (d: GPUDevice) => compute(d, MAKE)), [made.texture.createView()], 2);
  context.outputs.color.set(made);
};
const scaled = async (context: any) => {
  cooks.push(context.nodeId);
  const { device, cache } = context.capabilities.gpu, source = context.inputs.source as TextureHandle;
  const made = outputTexture(context, 'color', { width: source.width, height: source.height, format: 'rgba32float', usage: TextureUsage.STORAGE_BINDING });
  const gain = device.createBuffer({ size: 16, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST });
  device.queue.writeBuffer(gain, 0, new Float32Array([context.props.gain, 0, 0, 0]));
  dispatch(device, cache('pipeline', (d: GPUDevice) => compute(d, SCALE)), [source.texture.createView(), made.texture.createView(), { buffer: gain }]);
  context.outputs.color.set(made);
};

async function read(device: GPUDevice, handle: TextureHandle): Promise<Float32Array> {
  const row = Math.ceil(handle.width * 16 / 256) * 256;
  const buffer = device.createBuffer({ size: row * handle.height, usage: BufferUsage.COPY_DST | BufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture: handle.texture }, { buffer, bytesPerRow: row }, [handle.width, handle.height]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(1);
  const all = new Float32Array(buffer.getMappedRange().slice(0)), out = new Float32Array(handle.width * handle.height * 4);
  for (let y = 0; y < handle.height; y++) out.set(all.subarray(y * row / 4, y * row / 4 + handle.width * 4), y * handle.width * 4);
  buffer.destroy();
  return out;
}

const gpu = createDawnGpuHost();
const runtime = createRuntime({
  host: createNodeRuntimeHost({ gpu, modules: { resolve: async () => null } }),
  nodes: [
    { kind: 'definition-v1', moduleId: 'project.Maker', definition: maker, loadExecute: async () => make },
    { kind: 'definition-v1', moduleId: 'project.Scale', definition: scale, loadExecute: async () => scaled },
  ] as never,
});
const wire = (to: string) => ({ source: { nodeId: 'a', outputName: 'color' }, target: { nodeId: to, inputName: 'source' } });
const graph = await runtime.load({
  version: 1,
  nodes: [{ id: 'a', module: 'project.Maker' }, { id: 'b', module: 'project.Scale' }, { id: 'c', module: 'project.Scale' }],
  connections: [wire('b'), wire('c')],
} as never);
const out = (id: string) => graph.getOutput(id, 'color') as TextureHandle;
const check = async (id: string, gain: number) => {
  const pixels = await read(gpu.device as GPUDevice, out(id));
  for (let index = 0; index < WIDTH * HEIGHT; index++)
    assert.deepEqual([...pixels.subarray(index * 4, index * 4 + 4)], [-0.5 * gain, 2.5 * gain, (index % WIDTH) * gain, 200], `${id} pixel ${index}`);
};
try {
  assert.deepEqual((await graph.run()).diagnostics, []);
  assert.deepEqual([...cooks].sort(), ['a', 'b', 'c']);
  assert.deepEqual([out('a').layers, out('a').format], [2, 'rgba16float']);
  await check('b', 1);
  await check('c', 1);
  const kept = out('b');
  cooks.length = 0;
  await graph.setProp('c', 'gain', 4);
  await graph.run({ reuse: true });
  assert.deepEqual(cooks, ['c']);
  assert.equal(out('b'), kept);
  await check('b', 1);
  await check('c', 4);
  await graph.dispose();
  assert.equal(textureAlive(kept), false);
  console.log(JSON.stringify({ ok: true }));
} finally { await gpu.dispose(); }
