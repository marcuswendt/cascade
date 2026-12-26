/** What the renderer and its passes share: the camera's block, and small helpers. */
import { MAX_LIGHTS } from '@cascade/contracts';
import { LIGHT_FLOATS } from './lights.js';

// The numbers WebGPU gives these names. A browser has them as globals, Dawn does not.
export const BUFFER = { COPY_DST: 8, UNIFORM: 64, STORAGE: 128 } as const;
export const VERTEX = 1;
export const FRAGMENT = 2;

/** The camera's block, then a light count and room for every light. */
export const SCENE_BYTES = 128 + MAX_LIGHTS * LIGHT_FLOATS * 4;
export const SCENE = /* wgsl */ `
struct Lamp { at: vec4f, colour: vec4f, aim: vec4f }
struct Scene {
  projection: mat4x4f,
  headlight: vec4f,
  // Orthographic depth is z * depth.x + depth.y, 1 at the nearest.
  depth: vec2f,
  ambient: f32,
  perspective: u32,
  // In pixels, and samples along each side of one.
  size: vec2f,
  samples: u32,
  // Of each surface and each stroke by itself, so strokes that cross add up.
  opacity: f32,
  // Of the scene's lights. With none, the headlight.
  lampCount: u32,
  lamps: array<Lamp, ${MAX_LIGHTS}>,
}
@group(0) @binding(0) var<uniform> scene: Scene;

/** Where a copy stands, as packCopies.ts writes it: the columns of its turn and scale, then its middle. */
struct Place { columns: array<f32, 12>, colour: vec2u, width: f32, unused: u32 }
fn column(place: Place, i: u32) -> vec3f { return vec3f(place.columns[i * 3], place.columns[i * 3 + 1], place.columns[i * 3 + 2]); }
fn stand(place: Place, p: vec3f) -> vec3f {
  return column(place, 0) * p.x + column(place, 1) * p.y + column(place, 2) * p.z + column(place, 3);
}
fn placeColour(place: Place) -> vec4f { return vec4f(unpack2x16float(place.colour.x), unpack2x16float(place.colour.y)); }
`;

/** Something that is no copy: one of it, unmoved. */
export const ALONE = { shape: 0, first: 0, count: 1, coloured: false } as const;
export const UNMOVED = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);

/** Something on the card. */
export interface Held {
  /** What it holds there. */
  readonly bytes: number;
  destroy(): void;
}

/** The view moved to a mesh's own middle, in doubles, so that far from the origin nothing is lost. */
export function moveTo(out: Float32Array, view: ArrayLike<number>, origin: readonly [number, number, number]): void {
  out.set(view);
  for (let row = 0; row < 3; row += 1)
    out[12 + row] = view[row]! * origin[0] + view[4 + row]! * origin[1] + view[8 + row]! * origin[2] + view[12 + row]!;
}

export function store(device: GPUDevice, data: Float32Array | Uint32Array): GPUBuffer {
  const buffer = device.createBuffer({ size: Math.max(16, data.byteLength), usage: BUFFER.STORAGE, mappedAtCreation: true });
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  buffer.unmap();
  return buffer;
}
