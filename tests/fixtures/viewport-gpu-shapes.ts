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
