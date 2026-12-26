/**
 * How the 3D view draws packed copies: whole, as boxes, or as dots.
 *
 * The renderer places one shape at a time, so memory is not the limit; the time
 * of one redraw is, because orbiting redraws. The choice depends on the scene
 * and never on the camera, so nothing changes under an orbit.
 */
import { createGeometry, PRIMITIVE_KINDS, type Geometry } from '@cascade/contracts';

/**
 * The most faces one redraw draws, ordinary geometry included: the largest
 * round number that stayed around 300 ms in Studio on an Apple silicon Mac
 * (1.5 million 320 ms, 2 million 390 ms, in a 750 by 1332 pixel view).
 */
export const FACE_BUDGET = 1_500_000;

/**
 * The most copies drawn as boxes. Placing a copy costs more than its six faces:
 * 100,000 boxes redrew in 380 ms, 300,000 in over a second.
 */
const MAX_BOXES = 100_000;

export interface CopyLimits {
  /** Faces in one redraw, ordinary geometry included. */
  faces: number;
  /** Copies drawn as boxes. */
  boxes: number;
  /** Copies drawn whole, where that has a limit of its own. */
  copies?: number;
}

const SOFTWARE: CopyLimits = { faces: FACE_BUDGET, boxes: MAX_BOXES };

/** The graphics card's: a place takes 64 bytes there, and a shape is drawn from one copy of it. */
export const CARD: CopyLimits = { faces: 500_000_000, boxes: 1_000_000, copies: 1_000_000 };

export type CopyMode = 'whole' | 'boxes' | 'dots';

export interface CopyPlan {
  mode: CopyMode;
  /** What to hand the renderer: with boxes, each shape swapped for its box. */
  geometries: readonly Geometry[];
  /** Faces to draw with every copy whole, and with every copy a box. */
  faces: number;
  boxFaces: number;
  /** Those of them that are no copy's. */
  ordinary: number;
  /** What the two numbers count: points, where no shape has a primitive. */
  unit: 'faces' | 'points';
}

/** A primitive of many corners counts as several, and a bare cloud by its points. */
function cost(shape: Geometry): number {
  if (shape.primitiveCount === 0) return shape.pointCount;
  return Math.max(shape.primitiveCount, Math.floor(shape.topology.vertexPoints.length / 4));
}

/** The corners of each side of a box, numbered by bit: x, then y, then z. */
const SIDES = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];
const RECTANGLE = [[0, 1, 3, 2]];
const LINE = [[0, 1]];

const boxes = new WeakMap<Geometry, Geometry>();

/**
 * A shape's bounding box as geometry: a box, a rectangle for a flat shape, a
 * line or a single point for a thinner one. It takes the first primitive's
 * colour and width, which `unpack` would put before the copy's own.
 */
export function boxOf(shape: Geometry): Geometry {
  let box = boxes.get(shape);
  if (box) return box;
  const position = shape.point.P!;
  const size = position.size as 2 | 3;
  const data = position.data as ArrayLike<number>;
  const min = new Array<number>(size).fill(Infinity);
  const max = new Array<number>(size).fill(-Infinity);
  for (let point = 0; point < shape.pointCount; point += 1)
    for (let axis = 0; axis < size; axis += 1) {
      const value = data[point * size + axis]!;
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
    }
  const spread = min.map((_, axis) => axis).filter((axis) => max[axis]! > min[axis]!);
  const corners = shape.pointCount === 0 ? 0 : 2 ** spread.length;
  const points = new Float64Array(corners * size);
  for (let corner = 0; corner < corners; corner += 1)
    for (let axis = 0; axis < size; axis += 1) {
      const bit = spread.indexOf(axis);
      points[corner * size + axis] = bit >= 0 && corner & (1 << bit) ? max[axis]! : min[axis]!;
    }
  const sides = shape.primitiveCount === 0 && spread.length < 1 ? [] : [[], LINE, RECTANGLE, SIDES][spread.length]!;
  const vertices = sides.flat();

  const primitive: Record<string, unknown> = {};
  for (const name of ['Cd', 'width']) {
    const attribute = shape.primitive[name];
    if (!attribute || shape.primitiveCount === 0 || sides.length === 0) continue;
    const first = Array.from(attribute.data as unknown as ArrayLike<number>).slice(0, attribute.size);
    const Data = attribute.data.constructor as new (values: number[]) => typeof attribute.data;
    primitive[name] = { ...attribute, data: new Data(sides.flatMap(() => first)) };
  }

  box = createGeometry({
    pointCount: corners,
    point: { P: { storage: 'f64', size, data: points } },
    primitive: primitive as Geometry['primitive'],
    topology: {
      vertexPoints: Int32Array.from(vertices),
      offsets: Int32Array.from([0, ...sides.map((_, index) => (index + 1) * sides[0]!.length)]),
      kinds: new Uint8Array(sides.length).fill(PRIMITIVE_KINDS.indexOf('poly')),
      closed: new Uint8Array(sides.length).fill(spread.length > 1 ? 1 : 0),
    },
  });
  boxes.set(shape, box);
  return box;
}

const boxed = new WeakMap<Geometry, Geometry>();

function withBoxes(geometry: Geometry): Geometry {
  if (!geometry.packed) return geometry;
  let out = boxed.get(geometry);
  if (!out) {
    out = { ...geometry, packed: { ...geometry.packed, shapes: geometry.packed.shapes.map(boxOf) } };
    boxed.set(geometry, out);
  }
  return out;
}

export function planCopies(geometries: readonly Geometry[], limits: CopyLimits = SOFTWARE): CopyPlan {
  let ordinary = 0;
  let copied = 0;
  let asBoxes = 0;
  let primitives = false;
  let count = 0;
  for (const geometry of geometries) {
    const packed = geometry.packed;
    ordinary += geometry.primitiveCount - (geometry.volumes?.length ?? 0) - (packed?.shape.length ?? 0);
    if (!packed) continue;
    const each = packed.shapes.map(cost);
    const eachBox = packed.shapes.map((shape) => cost(boxOf(shape)));
    primitives ||= packed.shapes.some((shape) => shape.primitiveCount > 0);
    count += packed.shape.length;
    for (const index of packed.shape) {
      copied += each[index]!;
      asBoxes += eachBox[index]!;
    }
  }
  const faces = ordinary + copied;
  const boxFaces = ordinary + asBoxes;
  // Without copies there is nothing to stand in for.
  const whole = copied === 0 || (faces <= limits.faces && count <= (limits.copies ?? Infinity));
  const mode = whole ? 'whole' : boxFaces <= limits.faces && count <= limits.boxes ? 'boxes' : 'dots';
  return {
    mode,
    geometries: mode === 'boxes' ? geometries.map(withBoxes) : geometries,
    faces,
    boxFaces,
    ordinary,
    unit: primitives || ordinary > 0 ? 'faces' : 'points',
  };
}

function amount(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toLocaleString('en', { maximumSignificantDigits: 2 })} billion`;
  return value >= 1_000_000
    ? `${(value / 1_000_000).toLocaleString('en', { maximumSignificantDigits: 2 })} million`
    : value.toLocaleString('en');
}

/** What the corner adds to the count of copies when they are not drawn whole. */
export function copyNote({ mode, faces, boxFaces, unit }: CopyPlan): string {
  if (mode === 'boxes') return `, shown as boxes: ${amount(faces)} ${unit} is too many to draw here`;
  if (mode === 'dots') return `, shown as dots: even as boxes, ${amount(boxFaces)} ${unit} is too many to draw here`;
  return '';
}
