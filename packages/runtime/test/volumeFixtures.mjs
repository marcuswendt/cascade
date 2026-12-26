import { PRIMITIVE_KINDS, createGeometry, createVolume } from "@cascade/contracts";

/** A 2x2x2 grid whose name and samples tell it apart from another one. */
export function grid(name, overrides = {}) {
  return createVolume({
    name, class: "density", size: [2, 2, 2], origin: [0, 0, 0], voxelSize: 1,
    data: new Float32Array(8).fill(name.length),
    ...overrides,
  });
}

/**
 * Geometry from a list of primitives: a volume stands for itself, and anything
 * else is a triangle with its own three points, starting at that x.
 */
export function geometryOf(primitives, extra = {}) {
  const triangles = primitives.filter((item) => typeof item === "number");
  const P = triangles.flatMap((x) => [x, 0, 0, x + 1, 0, 0, x, 1, 0]);
  const offsets = [0];
  for (const item of primitives) offsets.push(offsets.at(-1) + (typeof item === "number" ? 3 : 0));
  return createGeometry({
    pointCount: P.length / 3,
    point: { P: { storage: "f32", size: 3, data: Float32Array.from(P) } },
    topology: {
      vertexPoints: Int32Array.from({ length: P.length / 3 }, (_, index) => index),
      offsets: Int32Array.from(offsets),
      kinds: Uint8Array.from(primitives, (item) =>
        PRIMITIVE_KINDS.indexOf(typeof item === "number" ? "poly" : "volume")),
      closed: Uint8Array.from(primitives, (item) => (typeof item === "number" ? 1 : 0)),
    },
    volumes: primitives.filter((item) => typeof item !== "number"),
    ...extra,
  });
}

export const names = (geometry) => (geometry.volumes ?? []).map((volume) => volume.name);
