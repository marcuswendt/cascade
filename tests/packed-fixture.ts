import { createGeometry, PRIMITIVE_KINDS, type Geometry, type Volume } from '../packages/contracts/src/index';

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Two points joined by a line, from the origin to `x`. */
export function lineShape(x = 1): Geometry {
  return createGeometry({
    pointCount: 2,
    point: { P: { storage: 'f32', size: 3, data: Float32Array.of(0, 0, 0, x, 1, 0) } },
    topology: { vertexPoints: Int32Array.of(0, 1), offsets: Int32Array.of(0, 2), kinds: Uint8Array.of(0), closed: Uint8Array.of(0) },
  });
}

interface PackedOptions {
  readonly shapes?: readonly Geometry[];
  /** The shape of each copy; the copies stand at x = 0, 1, 2 … */
  readonly shape?: readonly number[];
  readonly transforms?: Float64Array;
  /** Adds a line of its own, from (5, 5) to (6, 6). */
  readonly line?: boolean;
  readonly volumes?: readonly Volume[];
}

/** Packed copies, then a line and volumes when asked for. */
export function packedGeometry({
  shapes = [lineShape()],
  shape = [0, 0, 0],
  transforms = Float64Array.from(shape.flatMap(() => IDENTITY)),
  line = false,
  volumes = [],
}: PackedOptions = {}): Geometry {
  const copies = shape.length;
  const places = shape.flatMap((_, index) => [index, 0, 0]);
  const pointCount = copies + (line ? 2 : 0);
  const kinds = [...shape.map(() => 'packed' as const), ...(line ? ['poly' as const] : []), ...volumes.map(() => 'volume' as const)];
  const ends = [...shape.map((_, index) => index + 1), ...(line ? [pointCount] : []), ...volumes.map(() => pointCount)];
  return createGeometry({
    pointCount,
    point: { P: { storage: 'f32', size: 3, data: Float32Array.from(line ? [...places, 5, 5, 0, 6, 6, 0] : places) } },
    topology: {
      vertexPoints: Int32Array.from({ length: pointCount }, (_, index) => index),
      offsets: Int32Array.from([0, ...ends]),
      kinds: Uint8Array.from(kinds, (kind) => PRIMITIVE_KINDS.indexOf(kind)),
      closed: new Uint8Array(kinds.length),
    },
    packed: { shapes, shape: Int32Array.from(shape), transforms },
    ...(volumes.length ? { volumes } : {}),
  });
}

/** `count` unturned 3x3s, the last one changed by the smallest step a double can take. */
export function nudged(count: number): Float64Array {
  const transforms = Float64Array.from({ length: count }, () => IDENTITY).length
    ? new Float64Array(count * 9)
    : new Float64Array(0);
  for (let copy = 0; copy < count; copy += 1) transforms.set(IDENTITY, copy * 9);
  transforms[count * 9 - 1] = 1 + Number.EPSILON;
  return transforms;
}
