/**
 * Shaded faces on the graphics card, matching the picture `shade.ts` makes. It
 * takes a device and a texture to draw to, and knows nothing of the DOM.
 *
 * Flat, one light fixed to the camera, nearest face wins with no see-through,
 * averaged from two by two samples. The picture is premultiplied, over nothing.
 */
import type { Camera } from '@cascade/contracts';
import { projectionMatrix, viewMatrix } from '@cascade/runtime/camera';
import { AMBIENT, LIGHT, NEAR_W, SUPERSAMPLE_LIMIT } from '@cascade/runtime/shade';
import type { FacePack } from './packFaces';

/** One geometry's faces on the card. */
export interface FaceMesh {
  /** What it holds on the card. */
  readonly bytes: number;
  destroy(): void;
}

export interface FaceRenderer {
  upload(pack: FacePack): FaceMesh;
  /** Clears the target, then draws every mesh and submits. */
  draw(camera: Camera, meshes: readonly FaceMesh[], target: GPUTexture): void;
  destroy(): void;
}

interface Uploaded extends FaceMesh {
  readonly pack: Pick<FacePack, 'origin' | 'radius'>;
  readonly corners: number;
  readonly uniform: GPUBuffer;
  readonly block: ArrayBuffer;
  readonly bind: GPUBindGroup;
}

// The numbers WebGPU gives these names. A browser has them as globals, Dawn does not.
const BUFFER = { COPY_DST: 8, UNIFORM: 64, STORAGE: 128 } as const;
const TEXTURE = { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 } as const;
const VERTEX = 1;

const FACES = /* wgsl */ `
struct Scene {
  projection: mat4x4f,
  lights: array<vec4f, 1>,
  // Orthographic depth is z * depth.x + depth.y, 1 at the nearest.
  depth: vec2f,
  ambient: f32,
  perspective: u32,
}
struct Mesh { view: mat4x4f, normals: u32, colours: u32 }
@group(0) @binding(0) var<uniform> scene: Scene;
@group(1) @binding(0) var<uniform> mesh: Mesh;
@group(1) @binding(1) var<storage> positions: array<f32>;
@group(1) @binding(2) var<storage> triangles: array<vec4u>;
@group(1) @binding(3) var<storage> normals: array<f32>;
@group(1) @binding(4) var<storage> colours: array<vec4f>;

struct Varying { @builtin(position) at: vec4f, @location(0) @interpolate(flat) colour: vec4f }

fn position(point: u32) -> vec3f {
  return vec3f(positions[point * 3], positions[point * 3 + 1], positions[point * 3 + 2]);
}
fn toView(p: vec3f) -> vec3f { return (mesh.view * vec4f(p, 1)).xyz; }
fn toClip(v: vec3f) -> vec4f {
  let c = scene.projection * vec4f(v, 1);
  // z / w grows towards the viewer. Under perspective only the near plane cuts.
  return vec4f(c.xy, select(v.z * scene.depth.x + scene.depth.y, ${NEAR_W}, scene.perspective == 1), c.w);
}
fn largest(v: vec3f) -> f32 { return max(abs(v.x), max(abs(v.y), abs(v.z))); }
/** Sized before anything is squared, or the normal of a tiny face comes out as nothing. */
fn unit(v: vec3f) -> vec3f {
  let size = largest(v);
  if (size == 0) { return vec3f(0); }
  return normalize(v / size);
}
fn faceNormal(triangle: u32, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
  if (mesh.normals == 1) {
    return vec3f(normals[triangle * 3], normals[triangle * 3 + 1], normals[triangle * 3 + 2]);
  }
  return cross(unit(b - a), unit(c - a));
}
fn shade(normal: vec3f, base: vec3f) -> vec3f {
  let light = scene.ambient + (1 - scene.ambient) * max(0.0, dot(normal, scene.lights[0].xyz));
  return round(clamp(base * light, vec3f(0), vec3f(1)) * 255) / 255;
}

@vertex fn vertex(@builtin(vertex_index) index: u32) -> Varying {
  let triangle = index / 3;
  let packed = triangles[triangle];
  let a = position(packed.x);
  let b = position(packed.y);
  let c = position(packed.z);
  let own = unit(faceNormal(triangle, a, b, c));
  var out: Varying;
  // No normal, no face: every corner beyond the far side.
  if (all(own == vec3f(0))) { out.at = vec4f(0, 0, -1, 1); return out; }
  var normal = normalize((mesh.view * vec4f(own, 0)).xyz);
  let from_ = select(vec3f(0, 0, -1), toView(a), scene.perspective == 1);
  if (dot(normal, from_) > 0) { normal = -normal; }
  var base = unpack4x8unorm(packed.w);
  if (mesh.colours == 1) { base = colours[triangle]; }
  let alpha = clamp(base.a, 0, 1);
  out.at = toClip(toView(position(packed[index % 3])));
  out.colour = vec4f(shade(normal, base.rgb) * alpha, alpha);
  return out;
}
@fragment fn fragment(in: Varying) -> @location(0) vec4f { return in.colour; }
`;

const AVERAGE = /* wgsl */ `
override SAMPLES: u32;
@group(0) @binding(0) var source: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let corner = vec2u(at.xy) * SAMPLES;
  var sum = vec4f(0);
  for (var i = 0u; i < SAMPLES * SAMPLES; i++) {
    sum += textureLoad(source, corner + vec2u(i % SAMPLES, i / SAMPLES), 0);
  }
  return sum / f32(SAMPLES * SAMPLES);
}
`;

const SCENE_BYTES = 96;
const MESH_BYTES = 80;

/** `format` is that of the textures it will draw to. */
export async function createFaceRenderer(device: GPUDevice, format: GPUTextureFormat): Promise<FaceRenderer> {
  const sceneLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VERTEX, buffer: { type: 'uniform' } }] });
  const meshLayout = device.createBindGroupLayout({
    entries: [0, 1, 2, 3, 4].map((binding) => ({ binding, visibility: VERTEX, buffer: { type: binding === 0 ? 'uniform' : 'read-only-storage' } })),
  });
  const facesModule = device.createShaderModule({ code: FACES });
  const averageModule = device.createShaderModule({ code: AVERAGE });
  const averaging = (samples: number) =>
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module: averageModule },
      fragment: { module: averageModule, targets: [{ format }], constants: { SAMPLES: samples } },
    });
  const [faces, one, four] = await Promise.all([
    device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [sceneLayout, meshLayout] }),
      vertex: { module: facesModule },
      fragment: { module: facesModule, targets: [{ format: 'rgba8unorm' }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    }),
    averaging(1),
    averaging(2),
  ]);

  const sceneUniform = device.createBuffer({ size: SCENE_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  const sceneBind = device.createBindGroup({ layout: sceneLayout, entries: [{ binding: 0, resource: { buffer: sceneUniform } }] });
  /** Stands in for the arrays a mesh does without. */
  const nothing = device.createBuffer({ size: 16, usage: BUFFER.STORAGE });
  let samples: Samples | undefined;

  const store = (data: Float32Array | Uint32Array): GPUBuffer => {
    const buffer = device.createBuffer({ size: Math.max(16, data.byteLength), usage: BUFFER.STORAGE, mappedAtCreation: true });
    new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    buffer.unmap();
    return buffer;
  };

  return {
    upload(pack) {
      const { origin, radius, positions, triangles, normals, colours } = pack;
      const uniform = device.createBuffer({ size: MESH_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
      const own = [uniform, store(positions), store(triangles), ...(normals ? [store(normals)] : []), ...(colours ? [store(colours)] : [])];
      const bound = [uniform, own[1]!, own[2]!, normals ? own[3]! : nothing, colours ? own[own.length - 1]! : nothing];
      const block = new ArrayBuffer(MESH_BYTES);
      new Uint32Array(block).set([normals ? 1 : 0, colours ? 1 : 0], 16);
      const mesh: Uploaded = {
        pack: { origin, radius },
        corners: (triangles.length / 4) * 3,
        uniform,
        block,
        bind: device.createBindGroup({ layout: meshLayout, entries: bound.map((buffer, binding) => ({ binding, resource: { buffer } })) }),
        bytes: own.reduce((sum, buffer) => sum + buffer.size, 0),
        destroy: () => own.forEach((buffer) => buffer.destroy()),
      };
      return mesh;
    },

    draw(camera, meshes, target) {
      const all = meshes as readonly Uploaded[];
      const { width, height } = target;
      if (!samples?.fits(width, height)) {
        samples?.destroy();
        samples = createSamples(device, width, height);
      }
      const view = viewMatrix(camera);
      const perspective = camera.projection !== 'orthographic';
      let near = -Infinity;
      let far = Infinity;
      for (const mesh of all) {
        const { origin, radius } = mesh.pack;
        // Moved to the mesh's own middle in doubles, so that far from the origin nothing is lost.
        const moved = new Float32Array(mesh.block, 0, 16);
        moved.set(view);
        for (let row = 0; row < 3; row += 1)
          moved[12 + row] = view[row]! * origin[0] + view[4 + row]! * origin[1] + view[8 + row]! * origin[2] + view[12 + row]!;
        device.queue.writeBuffer(mesh.uniform, 0, mesh.block);
        near = Math.max(near, moved[14]! + radius);
        far = Math.min(far, moved[14]! - radius);
      }
      const scene = new Float32Array(SCENE_BYTES / 4);
      scene.set(projectionMatrix(camera));
      scene.set(LIGHT, 16);
      if (!perspective && near > far) {
        // A little to spare at each end: software cuts nothing here.
        const scale = 0.98 / (near - far);
        scene.set([scale, 0.01 - far * scale], 20);
      }
      scene[22] = AMBIENT;
      new Uint32Array(scene.buffer)[23] = perspective ? 1 : 0;
      device.queue.writeBuffer(sceneUniform, 0, scene);

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: samples.colour.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        depthStencilAttachment: { view: samples.depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 },
      });
      pass.setPipeline(faces);
      pass.setBindGroup(0, sceneBind);
      for (const mesh of all) {
        pass.setBindGroup(1, mesh.bind);
        pass.draw(mesh.corners);
      }
      pass.end();
      const average = samples.each === 1 ? one : four;
      const flat = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      flat.setPipeline(average);
      flat.setBindGroup(0, device.createBindGroup({ layout: average.getBindGroupLayout(0), entries: [{ binding: 0, resource: samples.colour.createView() }] }));
      flat.draw(3);
      flat.end();
      device.queue.submit([encoder.finish()]);
    },

    destroy() {
      samples?.destroy();
      samples = undefined;
      sceneUniform.destroy();
      nothing.destroy();
    },
  };
}

type Samples = ReturnType<typeof createSamples>;

/** What the faces are drawn to: two by two samples a pixel, or one where that is too many. */
function createSamples(device: GPUDevice, width: number, height: number) {
  const each = width * height > SUPERSAMPLE_LIMIT || Math.max(width, height) * 2 > device.limits.maxTextureDimension2D ? 1 : 2;
  const texture = (format: GPUTextureFormat) =>
    device.createTexture({ size: [width * each, height * each], format, usage: TEXTURE.RENDER_ATTACHMENT | TEXTURE.TEXTURE_BINDING });
  const colour = texture('rgba8unorm');
  const depth = texture('depth32float');
  return {
    each,
    colour,
    depth,
    fits: (w: number, h: number) => w === width && h === height,
    destroy() {
      colour.destroy();
      depth.destroy();
    },
  };
}
