/**
 * A geometry's shaded faces as the arrays the graphics card draws from. No GPU
 * and no DOM here. Lines and dots are packed in `packLines.ts`.
 */
import type { Color, Geometry } from '@cascade/contracts';
import { DEFAULT_FILL, numericAttribute, surfaceFaces } from '../shade.js';
import { cornerNormals, materialWriter } from './materials.js';
import { triangulate } from './triangulate.js';

export interface FacePack {
  /** Zero, or the middle of bounds far from it. Positions are kept from here, or large coordinates jitter. */
  origin: readonly [number, number, number];
  /** No point is further than this from the origin. */
  radius: number;
  /** Three for each point. */
  positions: Float32Array;
  /** Four for each triangle: three points, then its colour as 8-bit RGBA, red lowest. */
  triangles: Uint32Array;
  /**
   * Three for each triangle, one long: its whole face's normal. Only where some
   * face has more than three corners; a triangle's own follows from its points.
   */
  normals?: Float32Array;
  /** Four for each triangle, in place of the 8-bit colour, where one is brighter than 1. */
  colours?: Float32Array;
  /** Four words for each triangle, where the primitives have a material. Only seen under lights. */
  materials?: Uint32Array;
  /** A normal for each corner of each triangle, where the geometry has `N`. Only seen under lights. */
  corners?: Uint32Array;
}

export const byte = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 255);

/** Undefined where nothing is shaded: the software renderer's own test decides. Without `lit` it leaves out what only lights show. */
export function packFaces(geometry: Geometry, fill: Color = DEFAULT_FILL, lit = true): FacePack | undefined {
  const position = geometry.point.P;
  if (!position || position.storage === 'string' || position.size < 3) return undefined;
  const surface = surfaceFaces(geometry);
  if (!surface) return undefined;
  const { vertexPoints, offsets } = geometry.topology;
  const cd = numericAttribute(geometry.primitive.Cd, 'primitive.Cd', [4]);
  const { positions, origin, radius } = recentre(position.data as ArrayLike<number>, position.size, geometry.pointCount);

  let count = 0;
  let most = 3;
  let bright = false;
  for (let face = 0; face < surface.length; face += 1) {
    if (!surface[face]) continue;
    const corners = offsets[face + 1]! - offsets[face]!;
    count += corners - 2;
    if (corners > most) most = corners;
    if (cd && (cd.data[face * 4]! > 1 || cd.data[face * 4 + 1]! > 1 || cd.data[face * 4 + 2]! > 1)) bright = true;
  }
  const triangles = new Uint32Array(count * 4);
  const normals = most > 3 ? new Float32Array(count * 3) : undefined;
  const colours = bright ? new Float32Array(count * 4) : undefined;
  const materials = lit ? materialWriter(geometry, count) : undefined;
  const normalOf = lit ? cornerNormals(geometry) : undefined;
  const cornerBits = normalOf && new Uint32Array(count * 3);

  const polygon = new Polygon(position.data as ArrayLike<number>, position.size, most);
  const own = fill as unknown as readonly number[];
  const plain = (byte(own[3]!) << 24) | (byte(own[2]!) << 16) | (byte(own[1]!) << 8) | byte(own[0]!);
  let written = 0;
  for (let face = 0; face < surface.length; face += 1) {
    if (!surface[face]) continue;
    const start = offsets[face]!;
    const corners = offsets[face + 1]! - start;
    // A face of no area is not drawn. A triangle of none covers nothing anyway.
    if (normals && !polygon.read(vertexPoints, start, corners)) continue;
    if (corners > 3) polygon.split(corners);
    let colour = plain;
    if (cd) {
      const { data } = cd;
      const at = face * 4;
      colour = (byte(data[at + 3]!) << 24) | (byte(data[at + 2]!) << 16) | (byte(data[at + 1]!) << 8) | byte(data[at]!);
    }
    for (let piece = 0; piece < corners - 2; piece += 1) {
      const to = written * 4;
      for (let i = 0; i < 3; i += 1) {
        const corner = start + (corners > 3 ? polygon.pieces[piece * 3 + i]! : i);
        triangles[to + i] = vertexPoints[corner]!;
        if (cornerBits) cornerBits[written * 3 + i] = normalOf!(corner);
      }
      materials?.write(face, written);
      triangles[to + 3] = colour;
      if (normals) {
        normals[written * 3] = polygon.nx;
        normals[written * 3 + 1] = polygon.ny;
        normals[written * 3 + 2] = polygon.nz;
      }
      if (colours) for (let i = 0; i < 4; i += 1) colours[to + i] = cd!.data[face * 4 + i]!;
      written += 1;
    }
  }
  if (written === 0) return undefined;
  return {
    origin,
    radius,
    positions,
    triangles: triangles.subarray(0, written * 4),
    normals: normals?.subarray(0, written * 3),
    colours: colours?.subarray(0, written * 4),
    materials: materials?.data.subarray(0, written * 4),
    corners: cornerBits?.subarray(0, written * 3),
  };
}

/** Positions from a place near them. Two-wide ones lie at z = 0. */
export function recentre(data: ArrayLike<number>, size: number, count: number) {
  const middle = [0, 0, 0];
  let square = 0;
  for (let axis = 0; axis < Math.min(size, 3); axis += 1) {
    let low = Infinity;
    let high = -Infinity;
    for (let at = axis; at < count * size; at += size) {
      const value = data[at]!;
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (low > high) continue;
    // A box no further from zero than it is long keeps zero, where floats are finest:
    // what is near the viewer is more often there than halfway along something huge.
    const kept = Math.max(low, -high) <= high - low;
    if (!kept) middle[axis] = low + (high - low) / 2;
    square += Math.max(high - middle[axis]!, middle[axis]! - low) ** 2;
  }
  const [x, y, z] = middle as [number, number, number];
  const positions = new Float32Array(count * 3);
  for (let point = 0; point < count; point += 1) {
    positions[point * 3] = data[point * size]! - x;
    positions[point * 3 + 1] = data[point * size + 1]! - y;
    positions[point * 3 + 2] = size > 2 ? data[point * size + 2]! - z : 0;
  }
  return { positions, origin: [x, y, z] as const, radius: Math.sqrt(square) };
}

/** One face at a time: its corners, normal and triangles, in arrays used again. */
class Polygon {
  nx = 0;
  ny = 0;
  nz = 0;
  /** Corner numbers, three for each triangle. */
  readonly pieces: Uint32Array;
  /** Corners from the first one, so that far from the origin nothing is lost. */
  private readonly x: Float64Array;
  private readonly y: Float64Array;
  private readonly z: Float64Array;

  constructor(private readonly data: ArrayLike<number>, private readonly size: number, most: number) {
    this.pieces = new Uint32Array((most - 2) * 3);
    this.x = new Float64Array(most);
    this.y = new Float64Array(most);
    this.z = new Float64Array(most);
  }

  /** Reads the corners and works out Newell's normal, as `shade.ts` does; false where there is none. */
  read(vertexPoints: Int32Array, start: number, corners: number): boolean {
    const { data, size, x, y, z } = this;
    const first = vertexPoints[start]! * size;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 1; i < corners; i += 1) {
      const at = vertexPoints[start + i]! * size;
      x[i] = data[at]! - data[first]!;
      y[i] = data[at + 1]! - data[first + 1]!;
      z[i] = data[at + 2]! - data[first + 2]!;
      // The first corner is 0, 0, 0, so the edges that touch it add nothing.
      if (i === 1) continue;
      nx += y[i - 1]! * z[i]! - z[i - 1]! * y[i]!;
      ny += z[i - 1]! * x[i]! - x[i - 1]! * z[i]!;
      nz += x[i - 1]! * y[i]! - y[i - 1]! * x[i]!;
    }
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (length === 0) return false;
    this.nx = nx / length;
    this.ny = ny / length;
    this.nz = nz / length;
    return true;
  }

  /** Triangles of the face just read, seen along the axis its normal is nearest to. */
  split(corners: number): void {
    const { x, y, z, nx, ny, nz, pieces } = this;
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    if (az >= ax && az >= ay) triangulate(nz > 0 ? x : y, nz > 0 ? y : x, corners, pieces);
    else if (ax >= ay) triangulate(nx > 0 ? y : z, nx > 0 ? z : y, corners, pieces);
    else triangulate(ny > 0 ? z : x, ny > 0 ? x : z, corners, pieces);
  }
}
