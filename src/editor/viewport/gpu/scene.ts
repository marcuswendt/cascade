/** What the renderer and its passes share: the camera's block, and small helpers. */

// The numbers WebGPU gives these names. A browser has them as globals, Dawn does not.
export const BUFFER = { COPY_DST: 8, UNIFORM: 64, STORAGE: 128 } as const;
export const VERTEX = 1;
export const FRAGMENT = 2;

export const SCENE_BYTES = 112;
export const SCENE = /* wgsl */ `
struct Scene {
  projection: mat4x4f,
  lights: array<vec4f, 1>,
  // Orthographic depth is z * depth.x + depth.y, 1 at the nearest.
  depth: vec2f,
  ambient: f32,
  perspective: u32,
  // In pixels, and samples along each side of one.
  size: vec2f,
  samples: u32,
}
@group(0) @binding(0) var<uniform> scene: Scene;
`;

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
