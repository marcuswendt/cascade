/** One cubic Bézier segment, measured along itself. */

export interface Cubic {
  readonly length: number;
  /** The curve parameter at a fraction of the length. */
  parameter(fraction: number): number;
  /** One component of the position at a curve parameter. */
  at(t: number, component: number): number;
}

/** Five-point Gauss-Legendre: offsets from the middle, and weights. */
const NODES = [0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664];
const WEIGHTS = [0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908, 0.23692688505618908];
const SPANS = 16;

/** `points` are the anchor, two handles and anchor, as indices into `data`. */
export function cubicSegment(data: ArrayLike<number>, size: number, points: readonly number[]): Cubic {
  const [a, b, c, d] = points.map((point) => point * size) as [number, number, number, number];
  const at = (t: number, component: number): number => {
    const s = 1 - t;
    return s * s * s * data[a + component]! + 3 * s * s * t * data[b + component]! + 3 * s * t * t * data[c + component]! + t * t * t * data[d + component]!;
  };
  const speed = (t: number): number => {
    const s = 1 - t;
    let total = 0;
    for (let axis = 0; axis < size; axis += 1)
      total += (3 * (s * s * (data[b + axis]! - data[a + axis]!) + 2 * s * t * (data[c + axis]! - data[b + axis]!) + t * t * (data[d + axis]! - data[c + axis]!))) ** 2;
    return Math.sqrt(total);
  };
  const arc = (from: number, to: number): number => {
    const half = (to - from) / 2;
    return half * NODES.reduce((total, node, index) => total + WEIGHTS[index]! * speed(from + half + half * node), 0);
  };
  const ends = new Float64Array(SPANS + 1);
  for (let span = 0; span < SPANS; span += 1) ends[span + 1] = ends[span]! + arc(span / SPANS, (span + 1) / SPANS);
  const length = ends[SPANS]!;

  const parameter = (fraction: number): number => {
    if (!(fraction > 0) || !(length > 0)) return 0;
    if (fraction >= 1) return 1;
    const target = fraction * length;
    let span = 0;
    while (span < SPANS - 1 && ends[span + 1]! < target) span += 1;
    const start = span / SPANS;
    let low = start;
    let high = (span + 1) / SPANS;
    let t = low + ((target - ends[span]!) / (ends[span + 1]! - ends[span]!)) * (high - low);
    // Newton's method, held inside the span: a handle on its anchor stops the curve.
    for (let step = 0; step < 24; step += 1) {
      const error = ends[span]! + arc(start, t) - target;
      if (Math.abs(error) <= length * 1e-12) break;
      if (error > 0) high = t;
      else low = t;
      const next = t - error / speed(t);
      t = next > low && next < high ? next : (low + high) / 2;
    }
    return t;
  };
  return { length, parameter, at };
}
