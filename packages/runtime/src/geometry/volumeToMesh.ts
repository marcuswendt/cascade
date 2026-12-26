import { createGeometry, emptyGeometry, PRIMITIVE_KINDS, type Geometry, type Volume } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { deleteElements } from "./delete.js";
import { mergeGeometries } from "./merge.js";
import { analyseMesh } from "./meshCheck.js";
import type { SolidKernel } from "./solidKernel.js";
import { volumeReader } from "./volumes.js";

export interface VolumeToMeshOptions {
  /** The distance to mesh at: 0 is the surface, above it grows, below it shrinks. */
  readonly isovalue?: number;
  /** The density to mesh at; inside is above it. */
  readonly fogIsovalue?: number;
  /** Only volumes of this name. Empty means every volume. */
  readonly name?: string;
}

/**
 * Volumes as closed solids of triangles, wound outwards.
 *
 * Everything else keeps its order, attributes and groups, and the solids come
 * after it, in the order of their volumes. A volume that never reaches the
 * isovalue leaves nothing. Where the inside runs into the grid's edge, the
 * solid closes flat on the outer sides of the edge voxels.
 */
export async function volumeToMesh(
  kernel: SolidKernel,
  geometry: Geometry,
  { isovalue = 0, fogIsovalue = 0.5, name = "" }: VolumeToMeshOptions = {},
): Promise<Geometry> {
  if (!Number.isFinite(isovalue) || !Number.isFinite(fogIsovalue))
    geometryError("isovalue", "the isovalues must be finite numbers");
  const read = volumeReader(geometry);
  const chosen: Volume[] = [];
  const mask = Uint8Array.from({ length: geometry.primitiveCount }, (_, primitive) => {
    const volume = read(primitive);
    if (!volume || (name && volume.name !== name)) return 0;
    chosen.push(volume);
    return 1;
  });
  if (chosen.length === 0) {
    if (name && geometry.volumes?.length)
      geometryError("volume-name", `no volume is named "${name}"; there is ${[...new Set(geometry.volumes.map((volume) => `"${volume.name}"`))].join(", ")}`);
    return geometry;
  }
  const solids: Geometry[] = [];
  // One at a time: the kernel's memory never shrinks, so it should hold one grid's mesh at most.
  for (const volume of chosen) solids.push(await meshOf(kernel, volume, volume.class === "distance" ? isovalue : fogIsovalue));
  return mergeGeometries([deleteElements(geometry, "primitive", mask), ...solids]);
}

async function meshOf(kernel: SolidKernel, volume: Volume, level: number): Promise<Geometry> {
  const { origin, voxelSize, axes } = volume;
  const box = insideBox(volume, level);
  if (!box) return emptyGeometry(3);
  // In grid units, where samples are whole numbers.
  const { vertices, triangles } = await kernel.levelSet(insideness(volume, level), box.min, box.max);
  const count = triangles.length / 3;
  const P = new Float64Array(vertices.length);
  for (let at = 0; at < P.length; at += 3)
    for (let axis = 0; axis < 3; axis += 1)
      P[at + axis] = origin[axis]! + voxelSize * (vertices[at]! * axes[axis]! + vertices[at + 1]! * axes[3 + axis]! + vertices[at + 2]! * axes[6 + axis]!);
  const [a, b, c, d, e, f, g, h, i] = axes;
  const vertexPoints = Int32Array.from(triangles);
  // Left-handed axes mirror the grid, which turns its faces inside out.
  if (a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g) < 0)
    for (let at = 0; at < vertexPoints.length; at += 3) {
      vertexPoints[at + 1] = triangles[at + 2]!;
      vertexPoints[at + 2] = triangles[at + 1]!;
    }
  return withoutFlatParts(createGeometry({
    ...emptyGeometry(3),
    pointCount: P.length / 3,
    point: { P: { storage: "f64", size: 3, data: P } },
    topology: {
      vertexPoints,
      offsets: Int32Array.from({ length: count + 1 }, (_, face) => face * 3),
      kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf("poly")),
      closed: new Uint8Array(count).fill(1),
    },
  }));
}

/**
 * The kernel moves points onto samples that nearly touch the surface, which
 * makes good triangles but can press a piece around one sample flat. Such a
 * piece is closed and holds nothing, so it goes.
 */
function withoutFlatParts(mesh: Geometry): Geometry {
  const { parts, partOfPrimitive } = analyseMesh(mesh);
  const flat = parts.map(({ volume, bounds: { min, max } }) =>
    volume !== null && Math.abs(volume) <= 1e-9 * Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) ** 3);
  return flat.includes(true)
    ? deleteElements(mesh, "primitive", Uint8Array.from(partOfPrimitive, (part) => (flat[part] ? 1 : 0)))
    : mesh;
}

/** The samples that are inside, with one layer of outside around them, or null when none is. */
export function insideBox({ size: [nx, ny, nz], data, class: kind }: Pick<Volume, "size" | "data" | "class">, level: number): { min: [number, number, number]; max: [number, number, number] } | null {
  const below = kind === "distance";
  const min: [number, number, number] = [nx, ny, nz];
  const max: [number, number, number] = [-1, -1, -1];
  for (let k = 0, row = 0; k < nz; k += 1)
    for (let j = 0; j < ny; j += 1, row += nx) {
      let first = 0, last = nx - 1;
      while (first < nx && !(below ? data[row + first]! < level : data[row + first]! > level)) first += 1;
      if (first === nx) continue;
      while (!(below ? data[row + last]! < level : data[row + last]! > level)) last -= 1;
      min[0] = Math.min(min[0], first);
      max[0] = Math.max(max[0], last);
      min[1] = Math.min(min[1], j);
      max[1] = Math.max(max[1], j);
      min[2] = Math.min(min[2], k);
      max[2] = k;
    }
  if (max[0] < 0) return null;
  return { min: [min[0] - 1, min[1] - 1, min[2] - 1], max: [max[0] + 1, max[1] + 1, max[2] + 1] };
}

/**
 * How far inside a point in grid units is: the samples, blended between, less
 * the level. Past the outermost samples an inside value falls to zero at half a
 * voxel, the edge of the grid's box, and is as far outside at a whole one.
 */
function insideness({ size, data, class: kind }: Volume, level: number): (x: number, y: number, z: number) => number {
  const [nx, ny, nz] = size;
  const [lastX, lastY, lastZ] = [nx - 1, ny - 1, nz - 1];
  const slice = nx * ny;
  const sign = kind === "distance" ? -1 : 1;
  return (x, y, z) => {
    const cx = x < 0 ? 0 : x > lastX ? lastX : x;
    const cy = y < 0 ? 0 : y > lastY ? lastY : y;
    const cz = z < 0 ? 0 : z > lastZ ? lastZ : z;
    const i = Math.floor(cx), j = Math.floor(cy), k = Math.floor(cz);
    const u = cx - i, v = cy - j, w = cz - k;
    const at = i + nx * (j + ny * k);
    let value = data[at]!;
    if (u || v || w) {
      // A step of zero past the last sample, where the weight is zero too.
      const right = u ? 1 : 0, up = v ? nx : 0, on = w ? slice : 0;
      const near = (value * (1 - u) + data[at + right]! * u) * (1 - v) + (data[at + up]! * (1 - u) + data[at + up + right]! * u) * v;
      const far = (data[at + on]! * (1 - u) + data[at + on + right]! * u) * (1 - v) + (data[at + on + up]! * (1 - u) + data[at + on + up + right]! * u) * v;
      value = near * (1 - w) + far * w;
    }
    const inside = sign * (value - level);
    // A sample at the level itself is outside, and must not read as neither.
    if (inside <= 0) return inside || -Number.MIN_VALUE;
    const over = Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz));
    return over ? inside * (1 - 2 * over) || -Number.MIN_VALUE : inside;
  };
}
