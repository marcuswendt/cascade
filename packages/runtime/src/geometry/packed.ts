import { POSITION_ATTRIBUTE, PRIMITIVE_KINDS, type Geometry, type Mat3, type Mat4, type PackedCopies } from "@cascade/contracts";

const PACKED_KIND = PRIMITIVE_KINDS.indexOf("packed");

/** Whether any shape has a third axis, so that its copies are solid even on 2D points. */
export function holdsSolidShape({ packed }: Geometry): boolean {
  return packed?.shapes.some((shape) => shape.point[POSITION_ATTRIBUTE]!.size === 3) ?? false;
}

/**
 * Packed copies under a column-major matrix: each copy's turn and scale. The
 * places are points and move with `P`; the shapes are shared, never touched.
 * As for `P`, a `mat3` leaves z alone. Shear, uneven scale and mirrors are all
 * kept, which is why volumes are stricter than this.
 */
export function transformPacked({ shapes, shape, transforms }: PackedCopies, matrix: Mat3 | Mat4): PackedCopies {
  const m = matrix as readonly number[];
  const linear = m.length === 9
    ? [m[0]!, m[1]!, 0, m[3]!, m[4]!, 0, 0, 0, 1]
    : [...m.slice(0, 3), ...m.slice(4, 7), ...m.slice(8, 11)];
  const moved = new Float64Array(transforms.length);
  for (let column = 0; column < transforms.length; column += 3)
    for (let row = 0; row < 3; row += 1)
      moved[column + row] =
        linear[row]! * transforms[column]! +
        linear[3 + row]! * transforms[column + 1]! +
        linear[6 + row]! * transforms[column + 2]!;
  return { shapes, shape, transforms: moved };
}

interface Box {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/**
 * A box around each copy, three-wide: its shape's box, turned and scaled with
 * it. On a turned or sheared copy that is somewhat larger than the copy, but
 * the shape is measured once however many copies there are.
 */
export function packedBoxes(geometry: Geometry, measure: (shape: Geometry) => Box | undefined): Box[] {
  const { packed, topology } = geometry;
  if (!packed) return [];
  const boxes = packed.shapes.map(measure);
  const { data, size } = geometry.point[POSITION_ATTRIBUTE]!;
  const result: Box[] = [];
  let entry = 0;
  topology.kinds.forEach((kind, primitive) => {
    if (kind !== PACKED_KIND) return;
    const start = entry * 9;
    const box = boxes[packed.shape[entry]!];
    entry += 1;
    if (!box) return;
    const place = topology.vertexPoints[topology.offsets[primitive]!]! * size;
    const min = [0, 1, 2].map((axis) => (axis < size ? data[place + axis]! : 0));
    const max = [...min];
    for (let side = 0; side < box.min.length; side += 1)
      for (let axis = 0; axis < 3; axis += 1) {
        const along = packed.transforms[start + side * 3 + axis]!;
        const a = along * box.min[side]!;
        const b = along * box.max[side]!;
        min[axis]! += Math.min(a, b);
        max[axis]! += Math.max(a, b);
      }
    result.push({ min, max });
  });
  return result;
}

/** A byte for each point that places copies and belongs to nothing else: `unpack` drops it. */
export function copyOnlyPoints({ pointCount, topology }: Geometry): Uint8Array {
  const { kinds, offsets, vertexPoints } = topology;
  const placing = new Uint8Array(pointCount);
  const used = new Uint8Array(pointCount);
  kinds.forEach((kind, primitive) => {
    const mask = kind === PACKED_KIND ? placing : used;
    for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1)
      mask[vertexPoints[vertex]!] = 1;
  });
  return placing.map((places, point) => (places && !used[point] ? 1 : 0));
}
