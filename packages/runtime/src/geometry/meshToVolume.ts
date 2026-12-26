import { createGeometry, createVolume, emptyGeometry, PRIMITIVE_KINDS, volumeArray, type Geometry, type VolumeClass, type VolumeVector } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { positionReader } from "./faces.js";
import { requireSolid, type MeshBounds } from "./meshCheck.js";
import { triangles } from "./surface.js";

export interface MeshToVolumeOptions {
  /** Voxels along the solid's longest side. Not used when `voxelSize` is set. */
  readonly divisions?: number;
  /** World size of a voxel. Grids of one voxel size then share one world lattice. */
  readonly voxelSize?: number;
  /** Voxels around the solid, at least 1. */
  readonly padding?: number;
  /** `density` is 1 inside and 0 outside, and passes 0.5 at the surface over two voxels. */
  readonly output?: VolumeClass;
  readonly name?: string;
}

/**
 * A closed solid as a grid of signed distances, or of density.
 *
 * All the work is in grid units, where samples are whole numbers, so neither a
 * tiny solid nor one far from the origin loses precision. Samples sit in the
 * middle of voxels: a face on a voxel's side then falls halfway between two
 * samples, where it meshes back cleanly.
 */
export function meshToVolume(geometry: Geometry, { divisions = 64, voxelSize, padding = 3, output = "distance", name = output }: MeshToVolumeOptions = {}): Geometry {
  requireSolid(geometry, "MeshToVolume's input");
  const frame = gridFrame(faceBounds(geometry), voxelSize, divisions, padding);
  const { size, origin, voxel } = frame;
  // Refuses a grid that is too large before it allocates anything.
  const data = volumeArray(size, voxel);
  const corners = gridTriangles(geometry, origin, voxel);
  const closest = new Int32Array(data.length).fill(-1);
  data.fill(Infinity);
  measureNear(corners, size, data, closest);
  for (let direction = 0; direction < 8; direction += 1) sweep(corners, size, data, closest, direction);
  // The sweep is done with `closest`, so the winding reuses it.
  const winding = closest.fill(0);
  countCrossings(corners, size, winding);
  const [nx, ny, nz] = size;
  for (let row = 0; row < ny * nz; row += 1) {
    let turns = 0;
    for (let index = row * nx; index < (row + 1) * nx; index += 1) {
      turns += winding[index]!;
      const distance = turns > 0 ? -data[index]! : data[index]!;
      data[index] = output === "distance" ? distance * voxel : Math.min(1, Math.max(0, 0.5 - distance / 2));
    }
  }
  return createGeometry({
    ...emptyGeometry(3),
    detail: geometry.detail,
    topology: {
      vertexPoints: new Int32Array(0),
      offsets: Int32Array.of(0, 0),
      kinds: Uint8Array.of(PRIMITIVE_KINDS.indexOf("volume")),
      closed: Uint8Array.of(0),
    },
    volumes: [createVolume({ name, class: output, size, origin, voxelSize: voxel, data })],
  });
}

/** Of the points faces use: a loose point far away must not stretch the grid. */
function faceBounds(geometry: Geometry): MeshBounds {
  const position = positionReader(geometry);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const point of geometry.topology.vertexPoints)
    for (let axis = 0; axis < 3; axis += 1) {
      const value = position(point, axis);
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  return { min, max };
}

function gridFrame({ min, max }: MeshBounds, voxelSize: number | undefined, divisions: number, padding: number) {
  if (!Number.isInteger(padding) || padding < 1) geometryError("volume-padding", `Padding must be a whole number of at least 1, not ${padding}.`);
  if (voxelSize === undefined && (!Number.isInteger(divisions) || divisions < 1)) geometryError("volume-divisions", `Divisions must be a whole number of at least 1, not ${divisions}.`);
  if (voxelSize !== undefined && !(voxelSize > 0 && voxelSize < Infinity)) geometryError("volume-voxel-size", `Voxel Size must be above zero, not ${voxelSize}.`);
  const extent = max.map((value, axis) => value - min[axis]!);
  const voxel = voxelSize ?? Math.max(...extent) / divisions;
  // Kept below what a size may hold, so that the refusal is about the limit.
  const cells = (count: number): number => Math.min(2 ** 31, Math.max(1, count)) + padding * 2;
  if (voxelSize === undefined) {
    // Centred, with slack so that rounding does not add a voxel.
    const size = extent.map((value) => cells(Math.ceil(value / voxel - 1e-6))) as unknown as VolumeVector;
    const origin = size.map((count, axis) => (min[axis]! + max[axis]!) / 2 - ((count - 1) / 2) * voxel) as unknown as VolumeVector;
    return { size, origin, voxel };
  }
  const first = min.map((value) => Math.floor(value / voxel));
  const size = max.map((value, axis) => cells(Math.ceil(value / voxel) - first[axis]!)) as unknown as VolumeVector;
  const origin = first.map((value) => (value - padding + 0.5) * voxel) as unknown as VolumeVector;
  return { size, origin, voxel };
}

/** Every face as triangles, nine numbers each, in grid units. */
function gridTriangles(geometry: Geometry, origin: VolumeVector, voxel: number): Float64Array {
  const position = positionReader(geometry);
  const { vertexPoints } = geometry.topology;
  const place = (vertex: number): number[] => [0, 1, 2].map((axis) => (position(vertexPoints[vertex]!, axis) - origin[axis]!) / voxel);
  const corners: number[] = [];
  // Slivers are kept: without them the crossings would not add up.
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1)
    for (const triangle of triangles(geometry, primitive, place, true))
      for (const vertex of triangle) corners.push(...place(vertex));
  return Float64Array.from(corners);
}

/** Exact distances for every sample within a voxel of a triangle. */
function measureNear(corners: Float64Array, [nx, ny, nz]: VolumeVector, data: Float32Array, closest: Int32Array): void {
  for (let t = 0; t < corners.length; t += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = corners.subarray(t, t + 9) as unknown as [number, number, number, number, number, number, number, number, number];
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 1)), x1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx) + 1));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 1)), y1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy) + 1));
    const z0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - 1)), z1 = Math.min(nz - 1, Math.floor(Math.max(az, bz, cz) + 1));
    // A large slanted triangle has a large box: each row keeps to a slab around its plane.
    let ux = (by - ay) * (cz - az) - (bz - az) * (cy - ay), uy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), uz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const length = Math.hypot(ux, uy, uz);
    if (length > 0) { ux /= length; uy /= length; uz /= length; }
    const slab = 1 + 1e-6;
    for (let k = z0; k <= z1; k += 1)
      for (let j = y0; j <= y1; j += 1) {
        let from = x0, to = x1;
        const rest = uy * (j - ay) + uz * (k - az);
        if (Math.abs(ux) > 1e-6) {
          const middle = ax - rest / ux, reach = slab / Math.abs(ux);
          from = Math.max(from, Math.ceil(middle - reach));
          to = Math.min(to, Math.floor(middle + reach));
        } else if (Math.abs(rest) > slab + 1e-6 * nx) continue;
        for (let i = from, index = from + nx * (j + ny * k); i <= to; i += 1, index += 1) {
          const distance = Math.sqrt(squaredDistance(corners, t, i, j, k));
          if (distance < data[index]!) {
            data[index] = distance;
            closest[index] = t;
          }
        }
      }
  }
}

/**
 * One pass over the grid from one of its eight corners: each sample tries the
 * closest triangles of the neighbours it has already passed. The distance to a
 * triangle is always exact, but a sample away from the surface may settle for one
 * that is not quite the closest: 0.31 voxels too far at worst, 0.015 on average,
 * on a torus of 50,000 triangles at 64 divisions, and less on finer grids. Trying
 * the diagonal neighbours too at least halves that and takes twice as long.
 */
function sweep(corners: Float64Array, [nx, ny, nz]: VolumeVector, data: Float32Array, closest: Int32Array, direction: number): void {
  const sx = direction & 1 ? -1 : 1, sy = direction & 2 ? -1 : 1, sz = direction & 4 ? -1 : 1;
  const back: number[] = [];
  for (let k = sz > 0 ? 0 : nz - 1, kn = 0; kn < nz; k += sz, kn += 1)
    for (let j = sy > 0 ? 0 : ny - 1, jn = 0; jn < ny; j += sy, jn += 1) {
      // The one along x comes last: the row's first sample has none.
      back.length = 0;
      if (jn) back.push(-nx * sy);
      if (kn) back.push(-nx * ny * sz);
      const straight = back.length;
      back.push(-sx);
      for (let i = sx > 0 ? 0 : nx - 1, n = 0; n < nx; i += sx, n += 1) {
        const index = i + nx * (j + ny * k);
        let own = data[index]!, triangle = closest[index]!;
        // Within a voxel it is exact already.
        if (own <= 1) continue;
        const before = own;
        for (let b = 0; b < (n ? straight + 1 : straight); b += 1) {
          const neighbour = index + back[b]!;
          const other = closest[neighbour]!;
          // Its triangle cannot be nearer than this, so most need no measuring.
          if (other === triangle || other < 0 || data[neighbour]! - 1 >= own) continue;
          const distance = Math.sqrt(squaredDistance(corners, other, i, j, k));
          if (distance < own) {
            own = distance;
            triangle = other;
          }
        }
        if (own < before) {
          data[index] = own;
          closest[index] = triangle;
        }
      }
    }
}

/** From (x, y, z) to the triangle at `t`, squared. */
function squaredDistance(corners: Float64Array, t: number, x: number, y: number, z: number): number {
  const ax = corners[t]!, ay = corners[t + 1]!, az = corners[t + 2]!;
  const abx = corners[t + 3]! - ax, aby = corners[t + 4]! - ay, abz = corners[t + 5]! - az;
  const acx = corners[t + 6]! - ax, acy = corners[t + 7]! - ay, acz = corners[t + 8]! - az;
  const px = x - ax, py = y - ay, pz = z - az;
  const d1 = abx * px + aby * py + abz * pz, d2 = acx * px + acy * py + acz * pz;
  if (d1 <= 0 && d2 <= 0) return px * px + py * py + pz * pz;
  const bb = abx * abx + aby * aby + abz * abz, bc = abx * acx + aby * acy + abz * acz, cc = acx * acx + acy * acy + acz * acz;
  const d3 = d1 - bb, d4 = d2 - bc, d5 = d1 - bc, d6 = d2 - cc;
  // How far along AB and AC the closest place is.
  let v: number, w: number;
  if (d3 >= 0 && d4 <= d3) { v = 1; w = 0; }
  else if (d6 >= 0 && d5 <= d6) { v = 0; w = 1; }
  else {
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) { v = d1 / (d1 - d3); w = 0; }
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { v = 0; w = d2 / (d2 - d6); }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + (d5 - d6)); v = 1 - w; }
    else { const sum = va + vb + vc; v = vb / sum; w = vc / sum; }
  }
  const dx = px - v * abx - w * acx, dy = py - v * aby - w * acy, dz = pz - v * abz - w * acz;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Along each row of samples, how the winding number changes: +1 where the row
 * enters the solid, -1 where it leaves, stored at the first sample past the
 * crossing. The running sum is above zero inside, for overlapping parts and
 * hollows too.
 *
 * Rows go through edges and corners all the time, so this must be exact. y and
 * z are rounded to a lattice fine enough that the side of an edge is computed
 * in whole numbers below 2^53, and a row that hits an edge counts as moved by
 * an infinitely small step, the same step for every triangle. A closed mesh is
 * still closed on the lattice, so no row ever crosses an odd number of times.
 */
function countCrossings(corners: Float64Array, [nx, ny, nz]: VolumeVector, winding: Int32Array): void {
  const unit = 2 ** (25 - Math.ceil(Math.log2(Math.max(ny, nz) + 1)));
  for (let t = 0; t < corners.length; t += 9) {
    const ay = Math.round(corners[t + 1]! * unit), az = Math.round(corners[t + 2]! * unit);
    const by = Math.round(corners[t + 4]! * unit), bz = Math.round(corners[t + 5]! * unit);
    const cy = Math.round(corners[t + 7]! * unit), cz = Math.round(corners[t + 8]! * unit);
    const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    if (area === 0) continue;
    const facing = Math.sign(area);
    const ax = corners[t]!, bx = corners[t + 3]!, cx = corners[t + 6]!;
    const low = Math.min(ax, bx, cx), high = Math.max(ax, bx, cx);
    const y0 = Math.ceil(Math.min(ay, by, cy) / unit), y1 = Math.floor(Math.max(ay, by, cy) / unit);
    const z0 = Math.ceil(Math.min(az, bz, cz) / unit), z1 = Math.floor(Math.max(az, bz, cz) / unit);
    for (let k = z0; k <= z1; k += 1)
      for (let j = y0; j <= y1; j += 1) {
        const y = j * unit, z = k * unit;
        const a = (cy - by) * (z - bz) - (cz - bz) * (y - by);
        if ((Math.sign(a) || tie(cy - by, cz - bz)) !== facing) continue;
        const b = (ay - cy) * (z - cz) - (az - cz) * (y - cy);
        if ((Math.sign(b) || tie(ay - cy, az - cz)) !== facing) continue;
        const c = (by - ay) * (z - az) - (bz - az) * (y - ay);
        if ((Math.sign(c) || tie(by - ay, bz - az)) !== facing) continue;
        const x = Math.min(high, Math.max(low, (a * ax + b * bx + c * cx) / area));
        const first = Math.max(0, Math.ceil(x));
        if (first < nx) winding[first + nx * (j + ny * k)]! -= facing;
      }
  }
}

/** The side of an edge for a point on it, once moved by a small step in y and a far smaller one in z. */
const tie = (dy: number, dz: number): number => -Math.sign(dz) || Math.sign(dy);
