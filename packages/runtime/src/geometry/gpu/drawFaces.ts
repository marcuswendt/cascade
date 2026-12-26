/**
 * Shaded faces: flat, lit by one light fixed to the camera or, when the scene has
 * lights, by those alone (`lights.ts`). Nearest wins with no see-through.
 */
import { NEAR_W } from '../shade.js';
import { LIT } from './lights.js';
import type { CopyGroup } from './packCopies.js';
import type { FacePack } from './packFaces.js';
import { ALONE, BUFFER, moveTo, SCENE, store, VERTEX, type Held } from './scene.js';

/** Faces to draw, at one place or at many. */
export interface FaceDraw extends Held {
  readonly pack: Pick<FacePack, 'origin' | 'radius'>;
  readonly corners: number;
  readonly first: number;
  readonly count: number;
  readonly uniform: GPUBuffer;
  readonly bind: GPUBindGroup;
}

/** One geometry's faces on the card, drawn where they are. */
export interface FaceMesh extends FaceDraw {
  /** The same faces at the places of a group. Goes with its own `destroy`, and before the mesh. */
  at(places: GPUBuffer, group: CopyGroup, pack: FaceDraw['pack']): FaceDraw;
}

const FACES = /* wgsl */ `${SCENE}
struct Mesh { view: mat4x4f, normals: u32, colours: u32, coloured: u32 }
@group(1) @binding(0) var<uniform> mesh: Mesh;
@group(1) @binding(1) var<storage> positions: array<f32>;
@group(1) @binding(2) var<storage> triangles: array<vec4u>;
@group(1) @binding(3) var<storage> normals: array<f32>;
@group(1) @binding(4) var<storage> colours: array<vec4f>;
@group(1) @binding(5) var<storage> places: array<Place>;

// Without lights the colour is the finished one. With them it is the face's own,
// and each sample is lit where it is.
struct Varying {
  @builtin(position) at: vec4f,
  @location(0) @interpolate(flat) colour: vec4f,
  @location(1) @interpolate(flat) normal: vec3f,
  @location(2) place: vec3f,
}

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
/** A normal is turned by the cofactors, so that uneven scale and shear leave it square to its face. */
fn turned(place: Place, normal: vec3f) -> vec3f {
  let size = max(largest(column(place, 0)), max(largest(column(place, 1)), largest(column(place, 2))));
  if (size == 0) { return vec3f(0); }
  let x = column(place, 0) / size;
  let y = column(place, 1) / size;
  let z = column(place, 2) / size;
  return cross(y, z) * normal.x + cross(z, x) * normal.y + cross(x, y) * normal.z;
}
fn shade(normal: vec3f, base: vec3f) -> vec3f {
  let light = scene.ambient + (1 - scene.ambient) * max(0.0, dot(normal, scene.headlight.xyz));
  return round(clamp(base * light, vec3f(0), vec3f(1)) * 255) / 255;
}

@vertex fn vertex(@builtin(vertex_index) index: u32, @builtin(instance_index) copy: u32) -> Varying {
  let place = places[copy];
  let triangle = index / 3;
  let packed = triangles[triangle];
  let a = position(packed.x);
  let b = position(packed.y);
  let c = position(packed.z);
  let own = unit(turned(place, unit(faceNormal(triangle, a, b, c))));
  var out: Varying;
  // No normal, no face: every corner beyond the far side.
  if (all(own == vec3f(0))) { out.at = vec4f(0, 0, -1, 1); return out; }
  var normal = normalize((mesh.view * vec4f(own, 0)).xyz);
  let from_ = select(vec3f(0, 0, -1), toView(stand(place, a)), scene.perspective == 1);
  if (dot(normal, from_) > 0) { normal = -normal; }
  var base = unpack4x8unorm(packed.w);
  if (mesh.colours == 1) { base = colours[triangle]; }
  if (mesh.coloured == 1) { base = placeColour(place); }
  let alpha = clamp(base.a, 0, 1);
  let corner = toView(stand(place, position(packed[index % 3])));
  out.at = toClip(corner);
  out.normal = normal;
  out.place = corner;
  if (scene.lampCount > 0) { out.colour = vec4f(base.rgb, alpha); }
  else { out.colour = vec4f(shade(normal, base.rgb) * alpha, alpha); }
  return out;
}
${LIT}
@fragment fn fragment(in: Varying) -> @location(0) vec4f {
  if (scene.lampCount == 0) { return in.colour * scene.opacity; }
  return vec4f(lit(in.colour.rgb, in.normal, in.place) * in.colour.a, in.colour.a) * scene.opacity;
}
`;

const MESH_BYTES = 80;

/** `unmoved` holds the one place of what is no copy. */
export async function createFacePass(device: GPUDevice, sceneLayout: GPUBindGroupLayout, unmoved: GPUBuffer) {
  const layout = device.createBindGroupLayout({
    entries: [0, 1, 2, 3, 4, 5].map((binding) => ({ binding, visibility: VERTEX, buffer: { type: binding === 0 ? 'uniform' : 'read-only-storage' } })),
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
      const own = [store(device, positions), store(device, triangles), ...(normals ? [store(device, normals)] : []), ...(colours ? [store(device, colours)] : [])];
      const bound = [own[0]!, own[1]!, normals ? own[2]! : nothing, colours ? own[own.length - 1]! : nothing];
      const at: FaceMesh['at'] = (places, { first, count, coloured }, pack) => {
        const uniform = device.createBuffer({ size: MESH_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
        device.queue.writeBuffer(uniform, 64, new Uint32Array([normals ? 1 : 0, colours ? 1 : 0, coloured ? 1 : 0]));
        return {
          pack,
          corners: (triangles.length / 4) * 3,
          first,
          count,
          uniform,
          bind: device.createBindGroup({ layout, entries: [uniform, ...bound, places].map((buffer, binding) => ({ binding, resource: { buffer } })) }),
          bytes: uniform.size,
          destroy: () => uniform.destroy(),
        };
      };
      const alone = at(unmoved, ALONE, { origin, radius });
      return {
        ...alone,
        at,
        bytes: own.reduce((sum, buffer) => sum + buffer.size, alone.bytes),
        destroy: () => [alone, ...own].forEach((held) => held.destroy()),
      };
    },

    /** Writes each mesh's place, and returns how near and far they reach along the view. */
    place(meshes: readonly FaceDraw[], view: ArrayLike<number>): readonly [near: number, far: number] {
      let near = -Infinity;
      let far = Infinity;
      const moved = new Float32Array(16);
      for (const { pack, uniform } of meshes) {
        moveTo(moved, view, pack.origin);
        device.queue.writeBuffer(uniform, 0, moved);
        near = Math.max(near, moved[14]! + pack.radius);
        far = Math.min(far, moved[14]! - pack.radius);
      }
      return [near, far];
    },

    draw(pass: GPURenderPassEncoder, meshes: readonly FaceDraw[]): void {
      pass.setPipeline(pipeline);
      for (const mesh of meshes) {
        pass.setBindGroup(1, mesh.bind);
        pass.draw(mesh.corners, mesh.count, 0, mesh.first);
      }
    },

    destroy: () => nothing.destroy(),
  };
}
