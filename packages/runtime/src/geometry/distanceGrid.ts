import { createVolume, volumeArray, type Volume, type VolumeVector } from "@cascade/contracts";

import { insideBox } from "./volumeToMesh.js";

/**
 * A distance volume being worked on. Its samples are counted in VOXELS, not in
 * world units, and may be written.
 */
export interface DistanceGrid {
  readonly size: VolumeVector;
  readonly data: Float32Array;
  /** Where its first sample is, in samples of the volume it came from. */
  readonly start: VolumeVector;
}

/** Bounds in a grid's samples, both ends counted. */
export interface GridBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/** Outside samples kept around a solid, as MeshToVolume leaves by default. */
export const MARGIN = 3;

/** Density beside a surface: 1 inside, 0 outside, 0.5 on it, falling evenly over `falloff`. */
export function densityAt(distance: number, falloff: number): number {
  return Math.min(1, Math.max(0, 0.5 - distance / falloff));
}

/** How far a foot may be from the zero surface, in voxels, to be believed. */
const FOOT_TOLERANCE = 0.6;

/**
 * A working copy with at least `margin` outside samples on every side of the
 * solid, or null when the volume holds nothing. Refused before allocating when
 * the grid would be too large. With `within`, bounds in the volume's samples,
 * it grows past the usual margin only as far as they reach.
 */
export function openGrid(volume: Volume, margin: number, within?: GridBox): DistanceGrid | null {
  const box = insideBox(volume, 0);
  if (!box) return null;
  const { size, data, voxelSize } = volume;
  // insideBox adds one layer of its own.
  const needed = (inner: number, reach: number): number =>
    Math.max(0, Math.min(margin, MARGIN) - 1 - inner, Math.min(margin - 1 - inner, Math.ceil(reach)));
  const low = box.min.map((least, axis) => needed(least, within ? -within.min[axis]! : Infinity));
  const high = box.max.map((most, axis) => needed(size[axis]! - 1 - most, within ? within.max[axis]! - size[axis]! + 1 : Infinity));
  return resize({ size, data, start: [0, 0, 0] }, low, high, voxelSize, 1 / voxelSize);
}

/** A grid more than twice as large as its solid needs, cropped. Any other is handed back. */
export function cropGrid(grid: DistanceGrid): DistanceGrid {
  const box = insideBox({ ...grid, class: "distance" }, 0);
  if (!box) return grid;
  const low = box.min.map((least) => Math.min(0, MARGIN - 1 - least));
  const high = box.max.map((most, axis) => Math.min(0, MARGIN - 1 - (grid.size[axis]! - 1 - most)));
  const kept = grid.size.reduce((total, n, axis) => total * (n + low[axis]! + high[axis]!), 1);
  // Fewer samples than before, so the voxel size cannot matter to the limit.
  return kept * 2 <= grid.data.length ? resize(grid, low, high, 1, 1) : grid;
}

/** The volume a grid has become, back in world units. */
export function closeGrid(volume: Volume, grid: DistanceGrid): Volume {
  const cropped = cropGrid(grid);
  for (let index = 0; index < cropped.data.length; index += 1) cropped.data[index]! *= volume.voxelSize;
  return placeGrid(volume, cropped);
}

/** A grid's samples as they are, in a volume like the one it came from. */
export function placeGrid(volume: Volume, { size, data, start }: DistanceGrid): Volume {
  const { voxelSize, axes, origin } = volume;
  const moved = origin.map((value, axis) =>
    value + voxelSize * (start[0] * axes[axis]! + start[1] * axes[3 + axis]! + start[2] * axes[6 + axis]!));
  return createVolume({ ...volume, size, data, origin: moved as unknown as VolumeVector });
}

/**
 * A copy with samples added to each side, or taken away where the count is
 * below zero. A solid that runs into the grid's edge is closed flat half a
 * voxel past it, as VolumeToMesh closes it. Other new samples carry on the
 * slope at the edge, which is right next to it and only a positive guess
 * further out: `redistance` measures those.
 */
export function resize({ size: [nx, ny, nz], data, start }: DistanceGrid, low: readonly number[], high: readonly number[], voxelSize: number, scale: number): DistanceGrid {
  const [lx, ly, lz] = low as [number, number, number];
  const size: VolumeVector = [nx + lx + high[0]!, ny + ly + high[1]!, nz + lz + high[2]!];
  const [mx, my, mz] = size;
  const result = volumeArray(size, voxelSize);
  const slope = (at: number, step: number, n: number): number => (n > 1 ? Math.max(0, data[at]! - data[at + step]!) : 1);
  for (let k = 0, to = 0; k < mz; k += 1)
    for (let j = 0; j < my; j += 1) {
      const y = j - ly, z = k - lz;
      const cy = Math.min(ny - 1, Math.max(0, y)), cz = Math.min(nz - 1, Math.max(0, z));
      const row = nx * (cy + ny * cz);
      const inRow = cy === y && cz === z;
      for (let i = 0; i < mx; i += 1, to += 1) {
        const x = i - lx;
        if (inRow && x >= 0 && x < nx) {
          const value = data[row + x]! * scale;
          const cut = value < -0.5 && (
            (x === 0 && lx > 0) || (x === nx - 1 && high[0]! > 0) ||
            (y === 0 && ly > 0) || (y === ny - 1 && high[1]! > 0) ||
            (z === 0 && lz > 0) || (z === nz - 1 && high[2]! > 0));
          result[to] = cut ? -0.5 : value;
          continue;
        }
        const cx = Math.min(nx - 1, Math.max(0, x));
        const at = row + cx, edge = data[at]! * scale;
        const ox = Math.abs(x - cx), oy = Math.abs(y - cy), oz = Math.abs(z - cz);
        if (edge < 0) {
          const past = Math.sqrt(ox * ox + oy * oy + oz * oz);
          result[to] = past - 1 + Math.min(0.5, -edge);
          continue;
        }
        let value = edge;
        if (ox) value += ox * scale * slope(at, cx ? -1 : 1, nx);
        if (oy) value += oy * scale * slope(at, cy ? -nx : nx, ny);
        if (oz) value += oz * scale * slope(at, cz ? -nx * ny : nx * ny, nz);
        result[to] = value;
      }
    }
  return { size, data: result, start: [start[0] - lx, start[1] - ly, start[2] - lz] };
}

/**
 * Make a grid a true distance again, measured from its own zero surface, which
 * stays where it is. `side` limits the work to the samples outside (1) or
 * inside (-1), for when the other side is right already. A grid with no
 * surface is left alone, and the answer is then false. `doubtful` names a side
 * whose values have only been shifted past a sharp edge, where they look like
 * distances and are not.
 *
 * Samples beside the surface are measured from the slopes around them, to a
 * fraction of a voxel. Each also gives its foot, the nearest place on the
 * surface. Eight sweeps then hand the feet on, every sample keeping the
 * nearest it is offered, and a last step slides each along the surface to
 * where it is truly nearest: without that, flat faces come out rippled.
 */
export function redistance({ size, data }: DistanceGrid, side: -1 | 0 | 1 = 0, doubtful: -1 | 0 | 1 = 0): boolean {
  const near = findNear(size, data);
  if (!near) return false;
  const slope = usualSlope(size, data, near.samples);
  if (Math.abs(slope - 1) > 0.1) for (let index = 0; index < data.length; index += 1) data[index]! /= slope;
  const work: Work = {
    size,
    source: data,
    distance: new Float32Array(data.length).fill(Infinity),
    seed: new Int32Array(data.length).fill(-1),
    feet: new Float32Array(near.samples.length * 3),
    normals: new Float32Array(near.samples.length * 3),
  };
  plantSeeds(work, near, doubtful);
  // Until all are reached, or no more can be: those keep the value they had.
  let missed = Infinity;
  for (let before = Infinity; missed > 0; before = missed) {
    for (let direction = 0; direction < 8; direction += 1) sweepFeet(work, direction, side);
    missed = 0;
    for (let index = 0; index < data.length; index += 1)
      if (work.distance[index] === Infinity && !(side !== 0 && data[index]! < 0 !== side < 0)) missed += 1;
    if (missed >= before) break;
  }
  slideFeet(work, side);
  const { distance } = work;
  for (let index = 0; index < data.length; index += 1)
    if (distance[index] !== Infinity) data[index] = data[index]! < 0 ? -distance[index]! : distance[index]!;
  return true;
}

interface Work {
  readonly size: VolumeVector;
  readonly source: Float32Array;
  /** Without a sign. */
  readonly distance: Float32Array;
  /** Which foot each sample measures to, or -1. */
  readonly seed: Int32Array;
  /** Three numbers a seed, in grid units. */
  readonly feet: Float32Array;
  readonly normals: Float32Array;
}

interface Near {
  /** Samples beside the surface, then the ring around those. */
  readonly samples: Int32Array;
  /** How many of them are beside it. */
  readonly beside: number;
}

/** The samples with a face neighbour of the other sign, and all neighbours of those. */
function findNear([nx, ny, nz]: VolumeVector, data: Float32Array): Near | null {
  const slice = nx * ny;
  const mark = new Uint8Array(data.length);
  let beside = 0;
  for (let k = 0, at = 0; k < nz; k += 1)
    for (let j = 0; j < ny; j += 1)
      for (let i = 0; i < nx; i += 1, at += 1) {
        const inside = data[at]! < 0;
        if (i + 1 < nx && data[at + 1]! < 0 !== inside) mark[at] = mark[at + 1] = 1;
        if (j + 1 < ny && data[at + nx]! < 0 !== inside) mark[at] = mark[at + nx] = 1;
        if (k + 1 < nz && data[at + slice]! < 0 !== inside) mark[at] = mark[at + slice] = 1;
        if (mark[at]) beside += 1;
      }
  if (beside === 0) return null;
  let ring = 0;
  for (let at = 0; at < mark.length; at += 1) {
    if (mark[at] !== 1) continue;
    const i = at % nx, j = Math.floor(at / nx) % ny, k = Math.floor(at / slice);
    for (let z = Math.max(0, k - 1); z <= Math.min(nz - 1, k + 1); z += 1)
      for (let y = Math.max(0, j - 1); y <= Math.min(ny - 1, j + 1); y += 1)
        for (let x = Math.max(0, i - 1); x <= Math.min(nx - 1, i + 1); x += 1) {
          const other = x + nx * y + slice * z;
          if (mark[other]) continue;
          mark[other] = 2;
          ring += 1;
        }
  }
  const samples = new Int32Array(beside + ring);
  for (let at = 0, one = 0, two = beside; at < mark.length; at += 1)
    if (mark[at] === 1) samples[one++] = at;
    else if (mark[at] === 2) samples[two++] = at;
  return { samples, beside };
}

/** How steep a field is where it changes sign, a sample, or null when it does not. */
export function surfaceSlope(size: VolumeVector, data: Float32Array): number | null {
  const near = findNear(size, data);
  return near && usualSlope(size, data, near.samples);
}

/** The middle slope of the field at the surface: 1 for a distance, 3 for one scaled by 3. */
function usualSlope(size: VolumeVector, data: Float32Array, samples: Int32Array): number {
  const step = Math.max(1, Math.floor(samples.length / 4096));
  const slopes: number[] = [];
  const out = new Float64Array(6);
  for (let n = 0; n < samples.length; n += step) {
    slopesAt(size, data, samples[n]!, out);
    const slope = Math.hypot(out[0]!, out[1]!, out[2]!);
    if (slope > 0) slopes.push(slope);
  }
  slopes.sort((a, b) => a - b);
  return slopes[slopes.length >> 1] ?? 1;
}

/**
 * The gradient across a sample (0 to 2), the least and the greatest slope its
 * one-sided differences allow (3, 4), and the distance to the plane through
 * the crossings on its three axes (5), Infinity without one.
 */
function slopesAt([nx, ny, nz]: VolumeVector, data: Float32Array, at: number, out: Float64Array): void {
  const own = data[at]!;
  let least = 0, most = 0, crossings = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const step = axis === 0 ? 1 : axis === 1 ? nx : nx * ny;
    const n = axis === 0 ? nx : axis === 1 ? ny : nz;
    const place = axis === 0 ? at % nx : axis === 1 ? Math.floor(at / nx) % ny : Math.floor(at / (nx * ny));
    let ahead = place + 1 < n ? data[at + step]! - own : NaN;
    let behind = place > 0 ? own - data[at - step]! : NaN;
    if (Number.isNaN(ahead)) ahead = Number.isNaN(behind) ? 0 : behind;
    if (Number.isNaN(behind)) behind = ahead;
    out[axis] = (ahead + behind) / 2;
    const a = Math.abs(ahead), b = Math.abs(behind);
    if (ahead * behind > 0) least += Math.min(a, b) ** 2;
    most += Math.max(a, b) ** 2;
    // The nearer crossing on this axis is where the field changes sign soonest.
    let rate = 0;
    if (own + ahead < 0 !== own < 0) rate = a;
    if (own - behind < 0 !== own < 0) rate = Math.max(rate, b);
    crossings += rate * rate;
  }
  out[3] = Math.sqrt(least);
  out[4] = Math.sqrt(most);
  out[5] = crossings ? Math.abs(own) / Math.sqrt(crossings) : Infinity;
}

/** Measure the samples around the surface and give each its foot. */
function plantSeeds(work: Work, { samples, beside }: Near, doubtful: number): void {
  const { size, source, distance, seed, feet, normals } = work;
  const [nx, ny] = size;
  const out = new Float64Array(6), probe = new Float64Array(4), place = new Float64Array(3);
  for (let n = 0; n < samples.length; n += 1) {
    const at = samples[n]!, own = source[at]!;
    slopesAt(size, source, at, out);
    let across = Math.sqrt(out[0]! * out[0]! + out[1]! * out[1]! + out[2]! * out[2]!);
    // Where a slope of 1 is possible the sample is a distance already. That
    // keeps sharp edges, whose slopes differ from side to side.
    const kept = out[3]! <= 1.02 && out[4]! >= 0.98;
    let value = Math.abs(own);
    if (!kept) value = across ? value / across : Infinity;
    if (n < beside) {
      if (!kept) value = Math.max(value, out[5]!);
      value = Math.min(value, nearestCrossing(size, source, at));
    } else {
      if (across < 1e-3) continue;
    }
    const i = at % nx, j = Math.floor(at / nx) % ny, k = Math.floor(at / (nx * ny));
    const toward = across < 1e-3 ? 0 : (own < 0 ? value : -value) / across;
    place[0] = i + toward * out[0]!;
    place[1] = j + toward * out[1]!;
    place[2] = k + toward * out[2]!;
    if (n < beside || !kept) {
      dropOnto(size, source, place, probe);
      const left = dropOnto(size, source, place, probe);
      if (n >= beside) {
        // Not on the surface: a neighbour's foot decides.
        if (left > 0.1) continue;
        value = Math.sqrt((i - place[0]!) ** 2 + (j - place[1]!) ** 2 + (k - place[2]!) ** 2);
      }
    } else {
      sampleAt(size, source, place[0]!, place[1]!, place[2]!, probe);
      const off = Math.abs(probe[0]!);
      if (off > 0.02 && doubtful !== 0 && own < 0 === doubtful < 0) {
        value = cornerDistance(size, source, at, doubtful, place);
        if (value === Infinity) continue;
        out[0] = (i - place[0]!) * doubtful;
        out[1] = (j - place[1]!) * doubtful;
        out[2] = (k - place[2]!) * doubtful;
        across = value;
      } else if (off > FOOT_TOLERANCE) continue;
    }
    distance[at] = value;
    seed[at] = n;
    feet.set(place, n * 3);
    if (across) for (let axis = 0; axis < 3; axis += 1) normals[n * 3 + axis] = out[axis]! / across;
  }
}

/**
 * From a sample to the corner or edge where the faces around it meet, which
 * the blended samples round off. The place moves onto the face it is furthest
 * beyond until it is beyond none. Infinity when the faces never meet nearby.
 */
function cornerDistance(size: VolumeVector, source: Float32Array, at: number, side: number, place: Float64Array): number {
  const [nx, ny, nz] = size;
  const i = at % nx, j = Math.floor(at / nx) % ny, k = Math.floor(at / (nx * ny));
  // A normal and how far along it the face lies, four numbers each.
  const found: { readonly doubt: number; readonly face: readonly [number, number, number, number] }[] = [];
  const out = new Float64Array(6);
  for (let z = Math.max(0, k - 2); z <= Math.min(nz - 1, k + 2); z += 1)
    for (let y = Math.max(0, j - 2); y <= Math.min(ny - 1, j + 2); y += 1)
      for (let x = Math.max(0, i - 2); x <= Math.min(nx - 1, i + 2); x += 1) {
        const other = x + nx * (y + ny * z);
        slopesAt(size, source, other, out);
        // On a crease the slopes belong to no one face.
        if (out[4]! - out[3]! > 0.1 || out[3]! < 0.9) continue;
        const across = Math.hypot(out[0]!, out[1]!, out[2]!);
        const a = out[0]! / across, b = out[1]! / across, c = out[2]! / across;
        const away = (x - i) ** 2 + (y - j) ** 2 + (z - k) ** 2;
        found.push({ doubt: out[4]! - out[3]! + 0.005 * away, face: [a, b, c, a * x + b * y + c * z - source[other]! / across] });
      }
  // One plane a face, the soundest: two that differ a little would meet far away.
  const faces: number[] = [];
  for (const { face } of found.sort((one, two) => one.doubt - two.doubt)) {
    let known = false;
    for (let f = 0; f < faces.length; f += 4)
      known ||= face[0] * faces[f]! + face[1] * faces[f + 1]! + face[2] * faces[f + 2]! > 0.9;
    if (!known) faces.push(...face);
  }
  place[0] = i;
  place[1] = j;
  place[2] = k;
  for (let turn = 0; turn < 24; turn += 1) {
    let furthest = 0.01, face = -1;
    for (let f = 0; f < faces.length; f += 4) {
      const beyond = side * (place[0]! * faces[f]! + place[1]! * faces[f + 1]! + place[2]! * faces[f + 2]! - faces[f + 3]!);
      if (beyond > furthest) {
        furthest = beyond;
        face = f;
      }
    }
    if (face < 0) {
      const length = Math.sqrt((i - place[0]!) ** 2 + (j - place[1]!) ** 2 + (k - place[2]!) ** 2);
      return length > 0 && length < 3 ? length : Infinity;
    }
    for (let axis = 0; axis < 3; axis += 1) place[axis]! -= side * furthest * faces[face + axis]!;
  }
  return Infinity;
}

/** Along the grid's axes: the surface is never further than this. */
function nearestCrossing([nx, ny, nz]: VolumeVector, data: Float32Array, at: number): number {
  const own = data[at]!, inside = own < 0;
  const i = at % nx, j = Math.floor(at / nx) % ny, k = Math.floor(at / (nx * ny));
  let furthest = 0;
  const look = (other: number): void => {
    if (other < 0 !== inside) furthest = Math.max(furthest, Math.abs(other - own));
  };
  if (i > 0) look(data[at - 1]!);
  if (i + 1 < nx) look(data[at + 1]!);
  if (j > 0) look(data[at - nx]!);
  if (j + 1 < ny) look(data[at + nx]!);
  if (k > 0) look(data[at - nx * ny]!);
  if (k + 1 < nz) look(data[at + nx * ny]!);
  return furthest ? Math.abs(own) / furthest : 1;
}

/** One pass over the grid in one of eight directions, handing feet on. */
function sweepFeet({ size: [nx, ny, nz], source, distance, seed, feet }: Work, direction: number, side: number): void {
  const sx = direction & 1 ? -1 : 1, sy = direction & 2 ? -1 : 1, sz = direction & 4 ? -1 : 1;
  const backY = -nx * sy, backZ = -nx * ny * sz;
  const outside = side > 0;
  for (let k = sz > 0 ? 0 : nz - 1, kn = 0; kn < nz; k += sz, kn += 1)
    for (let j = sy > 0 ? 0 : ny - 1, jn = 0; jn < ny; j += sy, jn += 1) {
      let at = (sx > 0 ? 0 : nx - 1) + nx * (j + ny * k);
      /** The seed of the sample just passed. */
      let passed = -1;
      for (let i = sx > 0 ? 0 : nx - 1, n = 0; n < nx; i += sx, n += 1, at += sx) {
        const before = seed[at]!;
        const byX = passed, byY = jn === 0 ? -1 : seed[at + backY]!, byZ = kn === 0 ? -1 : seed[at + backZ]!;
        passed = before;
        // Most samples agree with all their neighbours, and have nothing to gain.
        if ((byX === before || byX < 0) && (byY === before || byY < 0) && (byZ === before || byZ < 0)) continue;
        let own = distance[at]!;
        // Those beside the surface are measured already.
        if (own <= 1 || (side !== 0 && source[at]! >= 0 !== outside)) continue;
        let mine = before;
        if (byX >= 0 && byX !== mine) {
          const dx = i - feet[byX * 3]!, dy = j - feet[byX * 3 + 1]!, dz = k - feet[byX * 3 + 2]!;
          const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (length < own) {
            own = length;
            mine = byX;
          }
        }
        if (byY >= 0 && byY !== mine) {
          const dx = i - feet[byY * 3]!, dy = j - feet[byY * 3 + 1]!, dz = k - feet[byY * 3 + 2]!;
          const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (length < own) {
            own = length;
            mine = byY;
          }
        }
        if (byZ >= 0 && byZ !== mine) {
          const dx = i - feet[byZ * 3]!, dy = j - feet[byZ * 3 + 1]!, dz = k - feet[byZ * 3 + 2]!;
          const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (length < own) {
            own = length;
            mine = byZ;
          }
        }
        if (mine !== before) {
          distance[at] = own;
          seed[at] = mine;
          passed = mine;
        }
      }
    }
}

/**
 * Feet are about a voxel apart, so the nearest one is up to half a voxel to
 * the side of the nearest place. Step there along the surface, drop back onto
 * it, and keep the result when it is nearer.
 */
function slideFeet({ size, source, distance, seed, feet, normals }: Work, side: number): void {
  const [nx, ny, nz] = size;
  const probe = new Float64Array(4), place = new Float64Array(3);
  for (let k = 0, at = 0; k < nz; k += 1)
    for (let j = 0; j < ny; j += 1)
      for (let i = 0; i < nx; i += 1, at += 1) {
        const own = distance[at]!;
        if (own <= 1 || own === Infinity || (side !== 0 && source[at]! < 0 !== side < 0)) continue;
        const s = seed[at]! * 3;
        const a = normals[s]!, b = normals[s + 1]!, c = normals[s + 2]!;
        const dx = i - feet[s]!, dy = j - feet[s + 1]!, dz = k - feet[s + 2]!;
        const along = dx * a + dy * b + dz * c;
        const aside = own * own - along * along;
        // Too little to matter, or too far to be the same piece of surface.
        if (aside < 0.002 * own || aside > 6.25) continue;
        place[0] = i - along * a;
        place[1] = j - along * b;
        place[2] = k - along * c;
        let left = dropOnto(size, source, place, probe);
        if (left > 0.05) left = dropOnto(size, source, place, probe);
        if (left > 0.05) continue;
        const length = Math.sqrt((i - place[0]!) ** 2 + (j - place[1]!) ** 2 + (k - place[2]!) ** 2);
        if (length < own) distance[at] = length;
      }
}

/** Move a place down the slope to the zero surface, at most a voxel, and give how far it moved. */
function dropOnto(size: VolumeVector, data: Float32Array, place: Float64Array, probe: Float64Array): number {
  sampleAt(size, data, place[0]!, place[1]!, place[2]!, probe);
  const steepness = Math.sqrt(probe[1]! * probe[1]! + probe[2]! * probe[2]! + probe[3]! * probe[3]!);
  if (steepness < 0.1) return Infinity;
  const drop = Math.max(-1, Math.min(1, probe[0]! / steepness));
  for (let axis = 0; axis < 3; axis += 1) place[axis]! -= (drop * probe[axis + 1]!) / steepness;
  return Math.abs(drop);
}

/** The blended value at a place in grid units, then its gradient. */
function sampleAt([nx, ny, nz]: VolumeVector, data: Float32Array, x: number, y: number, z: number, out: Float64Array): void {
  const i = Math.max(0, Math.min(nx - 2, Math.floor(x))), j = Math.max(0, Math.min(ny - 2, Math.floor(y))), k = Math.max(0, Math.min(nz - 2, Math.floor(z)));
  const u = Math.max(0, Math.min(1, x - i)), v = Math.max(0, Math.min(1, y - j)), w = Math.max(0, Math.min(1, z - k));
  const at = i + nx * (j + ny * k), up = at + nx, on = at + nx * ny, both = on + nx;
  const a = data[at]!, b = data[at + 1]!, c = data[up]!, d = data[up + 1]!;
  const e = data[on]!, f = data[on + 1]!, g = data[both]!, h = data[both + 1]!;
  const ab = a + (b - a) * u, cd = c + (d - c) * u, ef = e + (f - e) * u, gh = g + (h - g) * u;
  const near = ab + (cd - ab) * v, far = ef + (gh - ef) * v;
  out[0] = near + (far - near) * w;
  out[1] = ((b - a) * (1 - v) + (d - c) * v) * (1 - w) + ((f - e) * (1 - v) + (h - g) * v) * w;
  out[2] = (cd - ab) * (1 - w) + (gh - ef) * w;
  out[3] = far - near;
}
