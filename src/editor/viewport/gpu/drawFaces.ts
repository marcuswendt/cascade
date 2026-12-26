/**
 * Shaded faces: flat, one light fixed to the camera, nearest wins with no
 * see-through.
 */
import { NEAR_W } from '@cascade/runtime/shade';
import type { FacePack } from './packFaces';
import { BUFFER, moveTo, SCENE, store, VERTEX, type Held } from './scene';

/** One geometry's faces on the card. */
export interface FaceMesh extends Held {
  readonly pack: Pick<FacePack, 'origin' | 'radius'>;
  readonly corners: number;
  readonly uniform: GPUBuffer;
  readonly block: ArrayBuffer;
  readonly bind: GPUBindGroup;
}

const FACES = /* wgsl */ `${SCENE}
struct Mesh { view: mat4x4f, normals: u32, colours: u32 }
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

const MESH_BYTES = 80;

export async function createFacePass(device: GPUDevice, sceneLayout: GPUBindGroupLayout) {
  const layout = device.createBindGroupLayout({
    entries: [0, 1, 2, 3, 4].map((binding) => ({ binding, visibility: VERTEX, buffer: { type: binding === 0 ? 'uniform' : 'read-only-storage' } })),
  });
  const module = device.createShaderModule({ code: FACES });
  const pipeline = await device.createRenderPipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [sceneLayout, layout] }),
    vertex: { module },
    fragment: { module, targets: [{ format: 'rgba8unorm' }] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
  });
  /** Stands in for the arrays a mesh does without. */
  const nothing = device.createBuffer({ size: 16, usage: BUFFER.STORAGE });

  return {
    upload({ origin, radius, positions, triangles, normals, colours }: FacePack): FaceMesh {
      const uniform = device.createBuffer({ size: MESH_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
      const own = [uniform, store(device, positions), store(device, triangles), ...(normals ? [store(device, normals)] : []), ...(colours ? [store(device, colours)] : [])];
      const bound = [uniform, own[1]!, own[2]!, normals ? own[3]! : nothing, colours ? own[own.length - 1]! : nothing];
      const block = new ArrayBuffer(MESH_BYTES);
      new Uint32Array(block).set([normals ? 1 : 0, colours ? 1 : 0], 16);
      return {
        pack: { origin, radius },
        corners: (triangles.length / 4) * 3,
        uniform,
        block,
        bind: device.createBindGroup({ layout, entries: bound.map((buffer, binding) => ({ binding, resource: { buffer } })) }),
        bytes: own.reduce((sum, buffer) => sum + buffer.size, 0),
        destroy: () => own.forEach((buffer) => buffer.destroy()),
      };
    },

    /** Writes each mesh's place, and returns how near and far they reach along the view. */
    place(meshes: readonly FaceMesh[], view: ArrayLike<number>): readonly [near: number, far: number] {
      let near = -Infinity;
      let far = Infinity;
      for (const { block, pack, uniform } of meshes) {
        const moved = new Float32Array(block, 0, 16);
        moveTo(moved, view, pack.origin);
        device.queue.writeBuffer(uniform, 0, block);
        near = Math.max(near, moved[14]! + pack.radius);
        far = Math.min(far, moved[14]! - pack.radius);
      }
      return [near, far];
    },

    draw(pass: GPURenderPassEncoder, meshes: readonly FaceMesh[]): void {
      pass.setPipeline(pipeline);
      for (const mesh of meshes) {
        pass.setBindGroup(1, mesh.bind);
        pass.draw(mesh.corners);
      }
    },

    destroy: () => nothing.destroy(),
  };
}
