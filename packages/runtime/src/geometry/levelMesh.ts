/**
 * The surface of a grid of samples at a level, as a closed mesh of triangles.
 *
 * Marching tetrahedra on the body-centred lattice: the samples plus the centres
 * of the cubes between them. Every lattice point has 14 neighbours, 6 along the
 * axes and 8 on the diagonals, and every tetrahedron is two neighbouring
 * centres with one edge of the square between them. A vertex on each lattice
 * edge that crosses the surface gives a mesh that is always closed and
 * manifold, but with slivers where the surface passes close to a lattice point.
 * There the point itself moves onto the surface and stands in for all its
 * crossings. Both ideas, and the limit of a quarter step on the move, follow
 * Manifold's level set (https://github.com/elalish/manifold, src/sdf.cpp,
 * Apache-2.0). The code is our own, and so is the rule that keeps it manifold.
 *
 * Manifold merges first and repairs the mesh after. Here a point only moves
 * when the merge is known to be harmless. Let A be its neighbours on the other
 * side that have not moved themselves: the crossings it would merge.
 *  - A and the rest of the 14 must each be connected. On the sphere of
 *    neighbours that makes A a disc, and shrinking separate discs of a surface
 *    to points leaves the same surface.
 *  - Around the edge to each neighbour that has moved, A must be one run and
 *    not the whole ring. Each run becomes a mesh edge between the two points,
 *    so this is what rules out a doubled edge. No other pair can be doubled:
 *    a moved point and a crossing share one lattice triangle at most.
 *  - A must leave three neighbours or more, or a piece could close on two
 *    points or on two copies of one triangle, which is flat.
 * All three depend on A alone, so they are one table. A point that may not move
 * keeps its separate crossings, which are always sound.
 */

import { geometryError } from "./attributes.js";

/** How close to a lattice point a crossing may lie when the point could not move: no triangle has zero area. */
const CLEARANCE = 0.01;
/** A point moves by less than a quarter of an edge, so no tetrahedron can turn over. */
const REACH = 3;
/** Set in the table for a merge that is never allowed. */
const NEVER = 1 << 15;

/**
 * By the neighbours that would merge, as bits: those which must not have moved.
 * Bits 0 to 5 are -x +x -y +y -z +z; bit 6 + n is the diagonal whose signs are
 * the bits of n, x lowest.
 */
let mergeTable: Uint16Array | undefined;
function buildMergeTable(): Uint16Array {
  const rings: number[][] = [];
  for (let axis = 0; axis < 3; axis += 1)
    for (let side = 0; side < 2; side += 1) {
      const u = 1 << (axis + 1) % 3, v = 1 << (axis + 2) % 3, base = side << axis;
      rings.push([base, base + u, base + u + v, base + v].map((n) => 6 + n));
    }
  for (let n = 0; n < 8; n += 1) {
    const axisOf = (axis: number) => 2 * axis + (n >> axis & 1);
    rings.push([axisOf(0), 6 + (n ^ 2), axisOf(2), 6 + (n ^ 1), axisOf(1), 6 + (n ^ 4)]);
  }
  const near = rings.map((ring) => ring.reduce((mask, bit) => mask | 1 << bit, 0));
  const connected = (set: number): boolean => {
    let seen = set & -set;
    for (let front = seen; front; ) {
      const bit = 31 - Math.clz32(front);
      const fresh = near[bit]! & set & ~seen;
      seen |= fresh;
      front = (front ^ 1 << bit) | fresh;
    }
    return seen === set;
  };
  const table = new Uint16Array(1 << 14).fill(NEVER);
  const all = table.length - 1;
  for (let set = 1; set < all; set += 1) {
    let rest = 0;
    for (let bits = all ^ set; bits; bits &= bits - 1) rest += 1;
    if (rest < 3 || !connected(set) || !connected(all ^ set)) continue;
    let bad = 0;
    rings.forEach((ring, bit) => {
      if ((near[bit]! & set) === near[bit]) bad |= 1 << bit;
      let runs = 0;
      ring.forEach((at, i) => { if (set >> at & 1 && !(set >> ring[(i + 1) % ring.length]! & 1)) runs += 1; });
      if (runs > 1) bad |= 1 << bit;
    });
    table[set] = bad;
  }
  return table;
}

/**
 * Triangles of a tetrahedron a, b, c, d by which of them are inside (a is bit
 * 0), wound outwards: the crossed edges in order. Edges are ab ac ad bc bd cd.
 */
const CROSSED: readonly (readonly number[])[] = [
  [], [0, 1, 2], [0, 4, 3], [1, 2, 4, 3], [1, 3, 5], [0, 3, 5, 2], [0, 4, 5, 1], [2, 4, 5],
  [2, 5, 4], [1, 5, 4, 0], [2, 5, 3, 0], [1, 5, 3], [3, 4, 2, 1], [0, 3, 4], [0, 2, 1], [],
];

/** The same numbers with as much room again. */
function longer<T extends Float64Array | Int32Array>(from: T, Kind: new (length: number) => T): T {
  let to: T;
  try {
    to = new Kind(2 * from.length);
  } catch {
    geometryError("mesh-size", "the volume's surface has too many triangles to hold in memory; use a coarser or smoother volume");
  }
  to.set(from);
  return to;
}

export interface LevelMesh {
  /** Three numbers a vertex, in grid units: sample (i, j, k) is at i, j, k. */
  readonly vertices: Float64Array;
  /** Three vertices a triangle, wound outwards. */
  readonly triangles: Int32Array;
}

/**
 * Inside is where `sign * (sample - level)` is above zero, blended between the
 * samples; `min` to `max` holds every inside sample and a layer around them. Past the grid an inside
 * value falls to zero at half a voxel, the edge of the grid's box.
 *
 * Works through the grid slice by slice and holds four slices at a time, so
 * beyond those its memory is that of the mesh.
 */
export function levelMesh(
  { size: [nx, ny, nz], data }: { readonly size: readonly [number, number, number]; readonly data: ArrayLike<number> },
  level: number, sign: 1 | -1, min: readonly number[], max: readonly number[],
): LevelMesh {
  const table = mergeTable ??= buildMergeTable();
  // Two more layers: every point that can move then has all its neighbours.
  const x0 = min[0]! - 2, y0 = min[1]! - 2, z0 = min[2]! - 2;
  const mx = max[0]! + 3 - x0, my = max[1]! + 3 - y0, mz = max[2]! + 3 - z0;
  const plane = mx * my;
  // Four slices of each, at (k & 3) * plane. Cube (i, j, k) has sample (i, j, k) as its lowest corner.
  const cornerValue = new Float64Array(4 * plane), centreValue = new Float64Array(4 * plane);
  const inside = new Uint8Array(4 * plane), mixed = new Uint8Array(4 * plane);
  // The vertex a lattice point moved to; -1 not looked at yet, -2 it stays.
  const cornerMoved = new Int32Array(4 * plane), centreMoved = new Int32Array(4 * plane);
  // The vertex on each lattice edge, or -1: from a corner along +x +y +z; from a centre to its 8 corners, then along +x +y +z.
  const cornerEdges = new Int32Array(3 * 4 * plane), centreEdges = new Int32Array(11 * 4 * plane);
  const lists = Array.from({ length: 4 }, () => new Int32Array(plane));
  const counts = [0, 0, 0, 0];

  let vertices = new Float64Array(3 * 4096), vertexEnd = 0;
  let triangles = new Int32Array(3 * 8192), triangleEnd = 0;
  const addVertex = (x: number, y: number, z: number): number => {
    if (vertexEnd === vertices.length) vertices = longer(vertices, Float64Array);
    vertices[vertexEnd] = x + x0;
    vertices[vertexEnd + 1] = y + y0;
    vertices[vertexEnd + 2] = z + z0;
    vertexEnd += 3;
    return vertexEnd / 3 - 1;
  };
  const addTriangle = (a: number, b: number, c: number): void => {
    if (a === b || b === c || c === a) return;
    if (triangleEnd === triangles.length) triangles = longer(triangles, Int32Array);
    triangles[triangleEnd] = a;
    triangles[triangleEnd + 1] = b;
    triangles[triangleEnd + 2] = c;
    triangleEnd += 3;
  };

  const clamp = (value: number, count: number) => (value < 0 ? 0 : value >= count ? count - 1 : value);
  const sample = (i: number, j: number, k: number) =>
    sign * (data[clamp(i + x0, nx) + nx * (clamp(j + y0, ny) + ny * clamp(k + z0, nz))]! - level);

  const loadCorners = (k: number): void => {
    const start = (k & 3) * plane;
    cornerMoved.fill(-1, start, start + plane);
    const z = k + z0, zOut = z < 0 || z >= nz;
    const from = Math.max(0, -x0), to = Math.min(mx, nx - x0);
    for (let j = 0, at = start; j < my; j += 1, at += mx) {
      const y = j + y0;
      if (zOut || y < 0 || y >= ny) {
        for (let i = 0; i < mx; i += 1) cornerValue[at + i] = -Math.abs(sample(i, j, k));
        inside.fill(0, at, at + mx);
        continue;
      }
      const row = x0 + nx * (y + ny * z);
      for (let i = from; i < to; i += 1) {
        const value = sign * (data[row + i]! - level);
        cornerValue[at + i] = value;
        inside[at + i] = value > 0 ? 1 : 0;
      }
      for (let i = 0; i < from; i += 1) { cornerValue[at + i] = -Math.abs(sample(i, j, k)); inside[at + i] = 0; }
      for (let i = to; i < mx; i += 1) { cornerValue[at + i] = -Math.abs(sample(i, j, k)); inside[at + i] = 0; }
    }
  };

  /** Finds the cubes with corners on both sides. Everything the mesh needs touches one of them. */
  const loadCubes = (k: number): void => {
    const start = (k & 3) * plane, up = (k + 1 & 3) * plane - start;
    centreValue.fill(NaN, start, start + plane);
    centreMoved.fill(-1, start, start + plane);
    mixed.fill(0, start, start + plane);
    const list = lists[k & 3]!;
    let count = 0;
    for (let j = 0; j < my - 1; j += 1) {
      const row = start + j * mx;
      let left = inside[row]! + inside[row + mx]! + inside[row + up]! + inside[row + up + mx]!;
      for (let at = row; at < row + mx - 1; at += 1) {
        const right = inside[at + 1]! + inside[at + 1 + mx]! + inside[at + 1 + up]! + inside[at + 1 + up + mx]!;
        const sum = left + right;
        left = right;
        if (sum === 0 || sum === 8) continue;
        mixed[at] = 1;
        list[count] = at - start;
        count += 1;
      }
    }
    counts[k & 3] = count;
  };

  const xLow = -x0, xHigh = nx - 1 - x0, yLow = -y0, yHigh = ny - 1 - y0, zLow = -z0, zHigh = nz - 1 - z0;
  /** The mean of a cube's corners; half a voxel past the grid, an inside mean is the surface itself. */
  const centreAt = (k: number, flat: number): number => {
    const at = (k & 3) * plane + flat;
    const known = centreValue[at]!;
    if (known === known) return known;
    const i = flat % mx, j = (flat - i) / mx;
    let value: number;
    if (i >= xLow && i < xHigh && j >= yLow && j < yHigh && k >= zLow && k < zHigh) {
      const on = (k + 1 & 3) * plane + flat;
      value = (cornerValue[at]! + cornerValue[at + 1]! + cornerValue[at + mx]! + cornerValue[at + mx + 1]!
        + cornerValue[on]! + cornerValue[on + 1]! + cornerValue[on + mx]! + cornerValue[on + mx + 1]!) / 8;
    } else {
      let sum = 0;
      for (let n = 0; n < 8; n += 1) sum += sample(i + (n & 1), j + (n >> 1 & 1), k + (n >> 2));
      value = Math.min(0, sum / 8);
    }
    centreValue[at] = value;
    return value;
  };

  const around = new Float64Array(14);
  /** Moves a lattice point onto the surface if it is close and the mesh stays sound. */
  const place = (own: number, moved: number, x: number, y: number, z: number): number => {
    let merging = 0, far = 0, toward = -1;
    for (let bit = 0; bit < 14; bit += 1) {
      const value = around[bit]!;
      if (value > 0 === own > 0) continue;
      merging |= 1 << bit;
      if (Math.abs(value) > far) { far = Math.abs(value); toward = bit; }
    }
    if (toward < 0 || far <= REACH * Math.abs(own)) return -2;
    if (table[merging & ~moved]! & (moved | NEVER)) return -2;
    const step = own / (own - around[toward]!);
    if (toward < 6) {
      const by = toward & 1 ? step : -step;
      return addVertex(toward < 2 ? x + by : x, toward >> 1 === 1 ? y + by : y, toward > 3 ? z + by : z);
    }
    const n = toward - 6, half = step / 2;
    return addVertex(n & 1 ? x + half : x - half, n & 2 ? y + half : y - half, n & 4 ? z + half : z - half);
  };

  const placeCorner = (k: number, flat: number): void => {
    const here = (k & 3) * plane + flat;
    if (cornerMoved[here] !== -1) return;
    cornerEdges.fill(-1, 3 * here, 3 * here + 3);
    const down = (k - 1 & 3) * plane + flat, up = (k + 1 & 3) * plane + flat;
    around[0] = cornerValue[here - 1]!; around[1] = cornerValue[here + 1]!;
    around[2] = cornerValue[here - mx]!; around[3] = cornerValue[here + mx]!;
    around[4] = cornerValue[down]!; around[5] = cornerValue[up]!;
    let moved = (cornerMoved[here - 1]! >= 0 ? 1 : 0) | (cornerMoved[here + 1]! >= 0 ? 2 : 0) | (cornerMoved[here - mx]! >= 0 ? 4 : 0)
      | (cornerMoved[here + mx]! >= 0 ? 8 : 0) | (cornerMoved[down]! >= 0 ? 16 : 0) | (cornerMoved[up]! >= 0 ? 32 : 0);
    for (let n = 0; n < 8; n += 1) {
      const cube = flat - 1 - mx + (n & 1) + (n & 2 ? mx : 0), level = k - 1 + (n >> 2);
      around[6 + n] = centreAt(level, cube);
      if (centreMoved[(level & 3) * plane + cube]! >= 0) moved |= 64 << n;
    }
    const i = flat % mx;
    cornerMoved[here] = place(cornerValue[here]!, moved, i, (flat - i) / mx, k);
  };

  const placeCentre = (k: number, flat: number): void => {
    const here = (k & 3) * plane + flat;
    if (centreMoved[here] !== -1) return;
    centreEdges.fill(-1, 11 * here, 11 * here + 11);
    const down = (k - 1 & 3) * plane + flat, up = (k + 1 & 3) * plane + flat;
    around[0] = centreAt(k, flat - 1); around[1] = centreAt(k, flat + 1);
    around[2] = centreAt(k, flat - mx); around[3] = centreAt(k, flat + mx);
    around[4] = centreAt(k - 1, flat); around[5] = centreAt(k + 1, flat);
    let moved = (centreMoved[here - 1]! >= 0 ? 1 : 0) | (centreMoved[here + 1]! >= 0 ? 2 : 0) | (centreMoved[here - mx]! >= 0 ? 4 : 0)
      | (centreMoved[here + mx]! >= 0 ? 8 : 0) | (centreMoved[down]! >= 0 ? 16 : 0) | (centreMoved[up]! >= 0 ? 32 : 0);
    for (let n = 0; n < 8; n += 1) {
      const corner = (n & 4 ? up : here) + (n & 1) + (n & 2 ? mx : 0);
      around[6 + n] = cornerValue[corner]!;
      if (cornerMoved[corner]! >= 0) moved |= 64 << n;
    }
    const i = flat % mx;
    centreMoved[here] = place(centreAt(k, flat), moved, i + 0.5, (flat - i) / mx + 0.5, k + 0.5);
  };

  // One square between two cubes: its lattice points are the two centres, then its four corners in turn.
  const X = new Float64Array(6), Y = new Float64Array(6), Z = new Float64Array(6), V = new Float64Array(6);
  const M = new Int32Array(6), at = new Int32Array(6), found = new Int32Array(4);
  /** The vertex on a lattice edge: where its first moved end is, or a new one at the crossing. */
  const crossing = (edges: Int32Array, slot: number, a: number, b: number): number => {
    const ma = M[a]!, mb = M[b]!;
    // Vertices are numbered as they are made, so the lower one moved first and took this edge.
    if (ma >= 0) return mb >= 0 && mb < ma ? mb : ma;
    if (mb >= 0) return mb;
    const known = edges[slot]!;
    if (known >= 0) return known;
    const t = Math.min(1 - CLEARANCE, Math.max(CLEARANCE, V[a]! / (V[a]! - V[b]!)));
    return edges[slot] = addVertex(X[a]! + t * (X[b]! - X[a]!), Y[a]! + t * (Y[b]! - Y[a]!), Z[a]! + t * (Z[b]! - Z[a]!));
  };
  const apart = (a: number, b: number): number =>
    (vertices[3 * a]! - vertices[3 * b]!) ** 2 + (vertices[3 * a + 1]! - vertices[3 * b + 1]!) ** 2 + (vertices[3 * a + 2]! - vertices[3 * b + 2]!) ** 2;

  /** The four tetrahedra around the edge from a cube's centre back to the one before it along an axis. */
  const square = (k: number, flat: number, axis: number): void => {
    const uAxis = (axis + 1) % 3, vAxis = (axis + 2) % 3;
    const i = flat % mx, j = (flat - i) / mx;
    at[1] = (k & 3) * plane + flat;
    at[0] = axis === 0 ? at[1]! - 1 : axis === 1 ? at[1]! - mx : (k - 1 & 3) * plane + flat;
    let signs = 0;
    for (let c = 0; c < 2; c += 1) {
      V[c] = centreValue[at[c]!]!;
      M[c] = centreMoved[at[c]!]!;
      if (V[c]! > 0) signs |= 1 << c;
      X[c] = i + 0.5; Y[c] = j + 0.5; Z[c] = k + 0.5;
    }
    (axis === 0 ? X : axis === 1 ? Y : Z)[0]! -= 1;
    for (let c = 0; c < 4; c += 1) {
      const n = (c === 1 || c === 2 ? 1 << uAxis : 0) | (c > 1 ? 1 << vAxis : 0);
      const spot = (k + (n >> 2) & 3) * plane + flat + (n & 1) + (n & 2 ? mx : 0);
      at[2 + c] = spot;
      V[2 + c] = cornerValue[spot]!;
      M[2 + c] = cornerMoved[spot]!;
      if (V[2 + c]! > 0) signs |= 4 << c;
      X[2 + c] = i + (n & 1); Y[2 + c] = j + (n >> 1 & 1); Z[2 + c] = k + (n >> 2);
    }
    if (signs === 0 || signs === 63) return;
    for (let c = 0; c < 4; c += 1) {
      const next = c + 1 & 3;
      const order = CROSSED[signs & 3 | (signs >> 2 + c & 1) << 2 | (signs >> 2 + next & 1) << 3]!;
      for (let e = 0; e < order.length; e += 1) {
        const edge = order[e]!;
        if (edge === 0) found[e] = crossing(centreEdges, 11 * at[0]! + 8 + axis, 0, 1);
        else if (edge === 5) {
          // From the lower of the two corners, along the axis they differ in.
          const low = c < 2 ? c : next === 0 ? 0 : 3, high = low === c ? next : c;
          found[e] = crossing(cornerEdges, 3 * at[2 + low]! + (c & 1 ? vAxis : uAxis), 2 + low, 2 + high);
        } else {
          const centre = edge < 3 ? 0 : 1, corner = edge & 1 ? c : next;
          const n = (corner === 1 || corner === 2 ? 1 << uAxis : 0) | (corner > 1 ? 1 << vAxis : 0) | (centre ? 0 : 1 << axis);
          found[e] = crossing(centreEdges, 11 * at[centre]! + n, centre, 2 + corner);
        }
      }
      const [p, q, r, s] = found as unknown as [number, number, number, number];
      if (order.length === 3) addTriangle(p, q, r);
      else if (order.length === 4) {
        // Four different vertices only when nothing moved here; the shorter diagonal is better then.
        if (p === q || q === r || r === s || s === p || apart(p, r) <= apart(q, s)) { addTriangle(p, q, r); addTriangle(p, r, s); }
        else { addTriangle(p, q, s); addTriangle(q, r, s); }
      }
    }
  };

  loadCorners(0);
  loadCorners(1);
  loadCubes(0);
  for (let k = 1; k < mz - 1; k += 1) {
    // Before this step: samples to k, cubes to k - 1.
    loadCorners(k + 1);
    loadCubes(k);
    const list = lists[k & 3]!, count = counts[k & 3]!, below = lists[k - 1 & 3]!, countBelow = counts[k - 1 & 3]!;
    // Samples of slice k: the cubes on both sides are known.
    for (let c = 0; c < countBelow; c += 1) {
      const flat = below[c]!;
      placeCorner(k, flat); placeCorner(k, flat + 1); placeCorner(k, flat + mx); placeCorner(k, flat + mx + 1);
    }
    for (let c = 0; c < count; c += 1) {
      const flat = list[c]!;
      placeCorner(k, flat); placeCorner(k, flat + 1); placeCorner(k, flat + mx); placeCorner(k, flat + mx + 1);
    }
    if (k < 2) continue;
    // Centres of slab k - 1, and the squares below and inside it.
    const lower = k - 1;
    const under = lists[k - 2 & 3]!, countUnder = counts[k - 2 & 3]!;
    for (let c = 0; c < countUnder; c += 1) placeCentre(lower, under[c]!);
    for (let c = 0; c < countBelow; c += 1) {
      const flat = below[c]!;
      placeCentre(lower, flat); placeCentre(lower, flat - 1); placeCentre(lower, flat + 1);
      placeCentre(lower, flat - mx); placeCentre(lower, flat + mx);
    }
    for (let c = 0; c < count; c += 1) placeCentre(lower, list[c]!);
    const here = (lower & 3) * plane;
    for (let c = 0; c < countBelow; c += 1) {
      const flat = below[c]!;
      square(lower, flat, 0); square(lower, flat, 1); square(lower, flat, 2);
      if (!mixed[here + flat + 1]) square(lower, flat + 1, 0);
      if (!mixed[here + flat + mx]) square(lower, flat + mx, 1);
    }
    for (let c = 0; c < countUnder; c += 1) if (!mixed[here + under[c]!]) square(lower, under[c]!, 2);
  }
  return { vertices: vertices.slice(0, vertexEnd), triangles: triangles.slice(0, triangleEnd) };
}
