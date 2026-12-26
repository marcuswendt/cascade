/**
 * A polygon with any number of corners as triangles, by clipping ears.
 *
 * Always `count - 2` triangles, whatever it is given: a ring that crosses
 * itself gets some answer rather than an error or an endless loop. A hole
 * arrives as a ring bridged to its outline, so two corners may share a place.
 */

let next = new Int32Array(64);
let previous = new Int32Array(64);
/** Corners that do not turn left: only these can lie inside an ear. */
let hollow = new Int32Array(64);
/** Where each corner is in `hollow`, or -1. */
let place = new Int32Array(64);

/**
 * `x` and `y` hold corners that run anticlockwise overall. Writes three corner
 * numbers for each triangle to `out`.
 */
export function triangulate(x: Float64Array, y: Float64Array, count: number, out: Uint32Array): void {
  // A fan with no triangle turned over covers a simple ring exactly, convex or not.
  let fan = true;
  for (let i = 1; fan && i + 1 < count; i += 1)
    fan = (x[i]! - x[0]!) * (y[i + 1]! - y[0]!) - (y[i]! - y[0]!) * (x[i + 1]! - x[0]!) >= 0;
  if (!fan) return clipEars(x, y, count, out);
  for (let i = 1, to = 0; i + 1 < count; i += 1) {
    out[to++] = 0;
    out[to++] = i;
    out[to++] = i + 1;
  }
}

/** Apart from the fan, which most faces are, so that those make no closures. */
function clipEars(x: Float64Array, y: Float64Array, count: number, out: Uint32Array): void {
  /** Twice the signed area: above zero for a left turn at `b`. */
  const turn = (a: number, b: number, c: number): number =>
    (x[b]! - x[a]!) * (y[c]! - y[a]!) - (y[b]! - y[a]!) * (x[c]! - x[a]!);
  if (next.length < count) {
    const size = Math.max(count, next.length * 2);
    next = new Int32Array(size);
    previous = new Int32Array(size);
    hollow = new Int32Array(size);
    place = new Int32Array(size);
  }
  let hollows = 0;
  /** Puts a corner in or out of `hollow` as it turns now. */
  const sort = (corner: number): void => {
    const is = turn(previous[corner]!, corner, next[corner]!) <= 0;
    if (is === place[corner]! >= 0) return;
    if (is) {
      place[corner] = hollows;
      hollow[hollows++] = corner;
    } else drop(corner);
  };
  const drop = (corner: number): void => {
    const at = place[corner]!;
    if (at < 0) return;
    const last = hollow[--hollows]!;
    hollow[at] = last;
    place[last] = at;
    place[corner] = -1;
  };
  for (let i = 0; i < count; i += 1) {
    next[i] = i + 1 === count ? 0 : i + 1;
    previous[i] = i === 0 ? count - 1 : i - 1;
    place[i] = -1;
  }
  for (let i = 0; i < count; i += 1) sort(i);

  const same = (a: number, b: number): boolean => x[a] === x[b] && y[a] === y[b];
  const blocked = (a: number, b: number, c: number): boolean => {
    const left = Math.min(x[a]!, x[b]!, x[c]!);
    const right = Math.max(x[a]!, x[b]!, x[c]!);
    const low = Math.min(y[a]!, y[b]!, y[c]!);
    const high = Math.max(y[a]!, y[b]!, y[c]!);
    for (let i = 0; i < hollows; i += 1) {
      const p = hollow[i]!;
      if (x[p]! < left || x[p]! > right || y[p]! < low || y[p]! > high) continue;
      if (same(p, a) || same(p, b) || same(p, c)) continue;
      if (turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0) return true;
    }
    return false;
  };

  let at = 0;
  let written = 0;
  /** Corners passed since the last ear. A whole round without one means a bad ring. */
  let passed = 0;
  for (let left = count; left > 2; ) {
    const a = previous[at]!;
    const c = next[at]!;
    const bend = turn(a, at, c);
    const ear =
      bend === 0 || (bend > 0 && (passed > left || !blocked(a, at, c))) || passed > 2 * left;
    if (!ear) {
      passed += 1;
      at = c;
      continue;
    }
    out[written++] = a;
    out[written++] = at;
    out[written++] = c;
    drop(at);
    next[a] = c;
    previous[c] = a;
    sort(a);
    sort(c);
    left -= 1;
    passed = 0;
    // Skipping one keeps the triangles from all meeting at one corner.
    at = next[c]!;
  }
}
