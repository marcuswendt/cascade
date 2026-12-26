/** Shapes for the tests of Studio's graphics-card view. */
import { createGeometry, PRIMITIVE_KINDS, type Geometry } from '@cascade/contracts';

export type V = readonly [number, number, number];

/** The colour of a face with none of its own, in 8 bits. */
export const grey = [184, 184, 189, 255];

export function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function mesh(positions: Float64Array, vertexPoints: Int32Array, offsets: Int32Array, colours?: Float32Array): Geometry {
  const count = offsets.length - 1;
  return createGeometry({
    pointCount: positions.length / 3,
    point: { P: { storage: 'f64', size: 3, data: positions } },
    primitive: (colours ? { Cd: { storage: 'f32', size: 4, data: colours } } : {}) as never,
    topology: {
      vertexPoints,
      offsets,
      kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf('poly')),
      closed: new Uint8Array(count).fill(1),
    },
  });
}

export function faces(points: readonly V[], rings: readonly (readonly number[])[], colours?: readonly (readonly number[])[]): Geometry {
  const offsets = [0];
  for (const ring of rings) offsets.push(offsets[offsets.length - 1]! + ring.length);
  return mesh(Float64Array.from(points.flat()), Int32Array.from(rings.flat()), Int32Array.from(offsets), colours && Float32Array.from(colours.flat()));
}

/** Six squares facing out, `half` from the middle. */
export function cube(middle: V = [0, 0, 0], half = 1, colours?: readonly (readonly number[])[]): Geometry {
  const points = Array.from({ length: 8 }, (_, i): V => [
    middle[0] + (i & 1 ? half : -half),
    middle[1] + (i & 2 ? half : -half),
    middle[2] + (i & 4 ? half : -half),
  ]);
  return faces(points, [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]], colours);
}

/** A closed sphere of radius 1: triangles at the poles, and between them squares or pairs of triangles. */
export function sphere(around: number, down: number, squares = false): Geometry {
  const positions = new Float64Array((around * (down - 1) + 2) * 3);
  let at = 3;
  positions[1] = 1;
  for (let j = 1; j < down; j += 1)
    for (let i = 0; i < around; i += 1) {
      const tilt = (j / down) * Math.PI;
      const turn = (i / around) * Math.PI * 2;
      positions[at++] = Math.sin(tilt) * Math.cos(turn);
      positions[at++] = Math.cos(tilt);
      positions[at++] = Math.sin(tilt) * Math.sin(turn);
    }
  positions[at + 1] = -1;
  const last = at / 3;
  const between = around * (down - 2);
  const vertices = new Int32Array(around * 6 + between * (squares ? 4 : 6));
  const offsets = new Int32Array(around * 2 + between * (squares ? 1 : 2) + 1);
  let vertex = 0;
  let face = 0;
  const add = (a: number, b: number, c: number, d = -1) => {
    vertices[vertex++] = a;
    vertices[vertex++] = b;
    vertices[vertex++] = c;
    if (d >= 0) vertices[vertex++] = d;
    offsets[++face] = vertex;
  };
  const point = (j: number, i: number) => 1 + (j - 1) * around + (i % around);
  for (let i = 0; i < around; i += 1) {
    add(0, point(1, i + 1), point(1, i));
    add(last, point(down - 1, i), point(down - 1, i + 1));
  }
  for (let j = 1; j + 1 < down; j += 1)
    for (let i = 0; i < around; i += 1) {
      const [a, b, c, d] = [point(j, i), point(j, i + 1), point(j + 1, i + 1), point(j + 1, i)];
      if (squares) add(a, b, c, d);
      else {
        add(a, b, c);
        add(a, c, d);
      }
    }
  return mesh(positions, vertices, offsets);
}

interface Stroke { points: readonly V[]; colour?: readonly number[]; width?: number; closed?: boolean }

/** Paths with a colour and a width each, then points that belong to none. */
export function strokes(paths: readonly Stroke[], loose: readonly V[] = []): Geometry {
  const points = [...paths.flatMap((path) => path.points), ...loose];
  const offsets = [0];
  for (const path of paths) offsets.push(offsets[offsets.length - 1]! + path.points.length);
  return createGeometry({
    pointCount: points.length,
    point: { P: { storage: 'f64', size: 3, data: Float64Array.from(points.flat()) } },
    primitive: {
      Cd: { storage: 'f32', size: 4, data: Float32Array.from(paths.flatMap((path) => path.colour ?? [1, 1, 1, 1])) },
      width: { storage: 'f32', size: 1, data: Float32Array.from(paths, (path) => path.width ?? 1) },
    } as never,
    topology: {
      vertexPoints: Int32Array.from({ length: offsets[paths.length]! }, (_, i) => i),
      offsets: Int32Array.from(offsets),
      kinds: new Uint8Array(paths.length).fill(PRIMITIVE_KINDS.indexOf('poly')),
      closed: Uint8Array.from(paths, (path) => (path.closed ? 1 : 0)),
    },
  });
}

interface Copy {
  at: V;
  /** Index into the shapes; the first unless given. */
  shape?: number;
  /** Where the shape's x, y and z go, nine numbers. */
  turn?: readonly number[];
  colour?: readonly number[];
  width?: number;
}

/** Packed copies, then the lines between points of its own when asked for. */
export function copies(shapes: readonly Geometry[], placed: readonly Copy[], paths: readonly Stroke[] = [], size: 2 | 3 = 3): Geometry {
  const points = [...placed.map(({ at }) => at), ...paths.flatMap((path) => path.points)];
  const all = [...placed, ...paths];
  const offsets = [0];
  for (const one of all) offsets.push(offsets[offsets.length - 1]! + ('points' in one ? one.points.length : 1));
  const poly = PRIMITIVE_KINDS.indexOf('poly');
  return createGeometry({
    pointCount: points.length,
    point: { P: { storage: 'f64', size, data: Float64Array.from(points.flatMap((point) => point.slice(0, size))) } },
    primitive: {
      ...(all.some((one) => one.colour) && { Cd: { storage: 'f32', size: 4, data: Float32Array.from(all.flatMap((one) => one.colour ?? [1, 1, 1, 1])) } }),
      ...(all.some((one) => one.width !== undefined) && { width: { storage: 'f32', size: 1, data: Float32Array.from(all, (one) => one.width ?? 0) } }),
    } as never,
    topology: {
      vertexPoints: Int32Array.from(points, (_, i) => i),
      offsets: Int32Array.from(offsets),
      kinds: Uint8Array.from(all, (one) => ('points' in one ? poly : PRIMITIVE_KINDS.indexOf('packed'))),
      closed: Uint8Array.from(all, (one) => ('closed' in one && one.closed ? 1 : 0)),
    },
    packed: {
      shapes,
      shape: Int32Array.from(placed, ({ shape = 0 }) => shape),
      transforms: Float64Array.from(placed.flatMap(({ turn }) => turn ?? [1, 0, 0, 0, 1, 0, 0, 0, 1])),
    },
  });
}
