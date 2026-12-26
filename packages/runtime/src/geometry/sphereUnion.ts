import type { VolumeVector } from "@cascade/contracts";

/** How far outside a sphere, in voxels, its samples are measured: as far as `redistance` looks around the surface. */
export const BAND = 4;

/**
 * The distance to the nearest sphere, for samples inside one or within the
 * band around it. Spheres are four numbers each, in grid units. `owner` is told
 * which sphere that is, by where its numbers start.
 */
export function splatSpheres(spheres: Float64Array, [nx, ny, nz]: VolumeVector, data: Float32Array, owner?: Int32Array): void {
  for (let at = 0; at < spheres.length; at += 4) {
    const x = spheres[at]!, y = spheres[at + 1]!, z = spheres[at + 2]!, radius = spheres[at + 3]!;
    const reach = radius + BAND, most = reach * reach;
    const k1 = Math.min(nz - 1, Math.floor(z + reach)), j1 = Math.min(ny - 1, Math.floor(y + reach));
    for (let k = Math.max(0, Math.ceil(z - reach)); k <= k1; k += 1)
      for (let j = Math.max(0, Math.ceil(y - reach)); j <= j1; j += 1) {
        const across = (j - y) * (j - y) + (k - z) * (k - z);
        if (across > most) continue;
        const half = Math.sqrt(most - across);
        const i1 = Math.min(nx - 1, Math.floor(x + half));
        const row = nx * (j + ny * k);
        for (let i = Math.max(0, Math.ceil(x - half)); i <= i1; i += 1) {
          const distance = Math.sqrt((i - x) * (i - x) + across) - radius;
          if (distance < data[row + i]!) {
            data[row + i] = distance;
            if (owner) owner[row + i] = at;
          }
        }
      }
  }
}

/** Samples this close to the wanted depth, in voxels, decide where a mesh of it goes. */
const BESIDE = 1.8;
/** An exact answer further than this from the measured one belongs to a wrong guess, in voxels. */
const BELIEVED = 0.4;
/** More spheres than this around one place are not all tried together. */
const CROWD = 8;

/**
 * Make the depths inside a union of spheres exact where they are near `depth`.
 * `data` holds measured distances, negative inside, and `near` those to the
 * nearest sphere. Measuring finds the creases between spheres to a fraction of
 * a voxel only, which shows as ripples in a surface `depth` below them. It is
 * good enough to find which spheres meet there, and those give the exact place.
 */
export function sharpenDepth(spheres: Float64Array, [nx, ny, nz]: VolumeVector, data: Float32Array, near: Float32Array, owner: Int32Array, depth: number): void {
  const slice = nx * ny;
  const measured = data.slice();
  const found: number[] = [];
  let fx = 0, fy = 0, fz = 0;
  const gather = (more: number): void => {
    found.length = 0;
    for (let c = Math.max(0, fz - more); c <= Math.min(nz - 1, fz + 1 + more); c += 1)
      for (let b = Math.max(0, fy - more); b <= Math.min(ny - 1, fy + 1 + more); b += 1)
        for (let a = Math.max(0, fx - more); a <= Math.min(nx - 1, fx + 1 + more); a += 1) {
          const sphere = owner[a + nx * b + slice * c]!;
          if (sphere < 0 || found.includes(sphere)) continue;
          if (found.push(sphere) > CROWD) return;
        }
  };
  for (let k = 1, at = slice; k < nz - 1; k += 1)
    for (let j = 0; j < ny; j += 1)
      for (let i = 0; i < nx; i += 1, at += 1) {
        const own = measured[at]!;
        // Where the measure agrees with the nearest sphere, that is exact already.
        if (Math.abs(own + depth) > BESIDE || own > near[at]! - 1e-4 || j === 0 || j === ny - 1 || i === 0 || i === nx - 1) continue;
        const sx = measured[at + 1]! - measured[at - 1]!, sy = measured[at + nx]! - measured[at - nx]!, sz = measured[at + slice]! - measured[at - slice]!;
        const step = -own / (Math.sqrt(sx * sx + sy * sy + sz * sz) || 1);
        fx = Math.floor(i + sx * step);
        fy = Math.floor(j + sy * step);
        fz = Math.floor(k + sz * step);
        // The spheres that own the samples around that place are the ones that meet there.
        gather(1);
        // A crowd finer than the voxels: the nearest few will do, and all of them would take minutes.
        if (found.length > CROWD) gather(0);
        const exact = wayOut(spheres, found, i, j, k);
        if (Math.abs(exact + own) < BELIEVED) data[at] = -exact;
      }
}

/**
 * How far a place inside some spheres is from the outside of them all. The
 * nearest way out is on one sphere, on the circle where two meet, or at a
 * corner where three do.
 */
function wayOut(spheres: Float64Array, chosen: readonly number[], x: number, y: number, z: number): number {
  let best = Infinity;
  const open = (px: number, py: number, pz: number): boolean => {
    for (const at of chosen) {
      const dx = px - spheres[at]!, dy = py - spheres[at + 1]!, dz = pz - spheres[at + 2]!, radius = spheres[at + 3]! - 1e-6;
      if (dx * dx + dy * dy + dz * dz < radius * radius) return false;
    }
    return true;
  };
  const away = (px: number, py: number, pz: number): number => Math.sqrt((px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2);
  for (const at of chosen) {
    const cx = spheres[at]!, cy = spheres[at + 1]!, cz = spheres[at + 2]!, radius = spheres[at + 3]!;
    const from = away(cx, cy, cz), grow = radius / from;
    if (from > 0 && Math.abs(radius - from) < best && open(cx + (x - cx) * grow, cy + (y - cy) * grow, cz + (z - cz) * grow)) best = Math.abs(radius - from);
  }
  for (let one = 0; one < chosen.length; one += 1)
    for (let two = one + 1; two < chosen.length; two += 1) {
      const a = chosen[one]!, b = chosen[two]!, ra = spheres[a + 3]!, rb = spheres[b + 3]!;
      let nx = spheres[b]! - spheres[a]!, ny = spheres[b + 1]! - spheres[a + 1]!, nz = spheres[b + 2]! - spheres[a + 2]!;
      const apart = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (apart < 1e-9) continue;
      nx /= apart; ny /= apart; nz /= apart;
      const along = (apart * apart + ra * ra - rb * rb) / (2 * apart), square = ra * ra - along * along;
      if (square <= 0) continue;
      const ring = Math.sqrt(square);
      const mx = spheres[a]! + nx * along, my = spheres[a + 1]! + ny * along, mz = spheres[a + 2]! + nz * along;
      const lift = (x - mx) * nx + (y - my) * ny + (z - mz) * nz;
      let ux = x - mx - lift * nx, uy = y - my - lift * ny, uz = z - mz - lift * nz;
      const off = Math.sqrt(ux * ux + uy * uy + uz * uz);
      // No place on the circle is nearer than this.
      const least = Math.sqrt(lift * lift + (ring - off) ** 2);
      if (least >= best) continue;
      if (off > 1e-9 && open(mx + (ux / off) * ring, my + (uy / off) * ring, mz + (uz / off) * ring)) {
        best = least;
        continue;
      }
      for (const c of chosen) {
        if (c === a || c === b) continue;
        const ex = spheres[c]! - mx, ey = spheres[c + 1]! - my, ez = spheres[c + 2]! - mz, rc = spheres[c + 3]!;
        const rise = ex * nx + ey * ny + ez * nz;
        ux = ex - rise * nx; uy = ey - rise * ny; uz = ez - rise * nz;
        const side = Math.sqrt(ux * ux + uy * uy + uz * uz);
        if (side < 1e-9) continue;
        ux /= side; uy /= side; uz /= side;
        const cos = (square + side * side + rise * rise - rc * rc) / (2 * ring * side);
        if (!(Math.abs(cos) < 1)) continue;
        const sin = Math.sqrt(1 - cos * cos);
        const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
        for (const turn of [sin, -sin]) {
          const px = mx + ring * (cos * ux + turn * vx), py = my + ring * (cos * uy + turn * vy), pz = mz + ring * (cos * uz + turn * vz);
          const distance = away(px, py, pz);
          if (distance < best && open(px, py, pz)) best = distance;
        }
      }
    }
  return best;
}
