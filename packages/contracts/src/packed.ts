/**
 * Packed copies: one shape, placed many times without copying it.
 *
 * A `packed` primitive has one vertex on one point. That point's `P` is where
 * the copy stands, so whatever moves, groups, colours or deletes points works
 * on copies as it is. What the primitive stands for lives beside the topology
 * in `Geometry.packed`: the k-th packed primitive owns entry k.
 *
 * This module does not import `geometry.ts`, which imports it and names the
 * shape type: `PackedCopies` and `PackedCopiesJson` are declared there.
 */

/** What has to be known of a shape to check it. */
interface PackedShape {
  readonly kind: "geometry";
  readonly packed?: unknown;
  readonly volumes?: unknown;
}

export interface PackedCopiesOf<Shape> {
  /**
   * The shapes, each listed once and shared between geometries, never copied.
   * A shape holds no packed copies and no volumes itself.
   */
  readonly shapes: readonly Shape[];
  /** Index into `shapes`, one per packed primitive. */
  readonly shape: Int32Array;
  /**
   * How each copy is turned and scaled about its place: nine numbers per packed
   * primitive, a column-major 3x3, so they are where the shape's x, y and z
   * axes go. A shape's point `s` stands at `P + M * s`. Shear, mirrors and a
   * scale of zero are all allowed.
   */
  readonly transforms: Float64Array;
}

/** The document form, with plain arrays. Each shape is written once. */
export interface PackedCopiesJsonOf<ShapeJson> {
  readonly shapes: readonly ShapeJson[];
  readonly shape: readonly number[];
  readonly transforms: readonly number[];
}

function fail(code: string, message: string): never {
  throw new TypeError(`geometry/packed-${code}: ${message}`);
}

/**
 * Check and freeze the packed copies of a geometry with `count` packed
 * primitives. `checkShape` validates a shape as a geometry of its own.
 */
export function checkPacked<Shape extends PackedShape>(
  packed: PackedCopiesOf<Shape>,
  count: number,
  checkShape: (shape: Shape) => void,
): void {
  if (typeof packed !== "object" || packed === null)
    fail("data", "packed must be an object with shapes, shape and transforms");
  const { shapes, shape, transforms } = packed;
  if (!Array.isArray(shapes)) fail("shapes", "packed.shapes must be a list of geometries");
  if (!(shape instanceof Int32Array) || !(transforms instanceof Float64Array))
    fail("storage", "packed.shape must be an Int32Array and packed.transforms a Float64Array");
  if (shape.length !== count)
    fail("count", `${count} packed primitives need ${count} entries in packed.shape, and there are ${shape.length}`);
  if (transforms.length !== count * 9)
    fail("transforms", `${count} packed primitives need ${count * 9} numbers in packed.transforms, and there are ${transforms.length}`);
  if (new Set(shapes).size !== shapes.length)
    fail("shapes", "packed.shapes lists the same shape twice");
  (shapes as readonly Shape[]).forEach((item, index) => {
    if (typeof item !== "object" || item === null || item.kind !== "geometry")
      fail("shapes", `packed.shapes[${index}] is not a geometry`);
    if (item.packed)
      fail("nested", `packed.shapes[${index}] holds packed copies itself; unpack it first`);
    if (item.volumes)
      fail("volume", `packed.shapes[${index}] holds a volume, which cannot be packed; turn it into a mesh first`);
    checkShape(item);
  });
  for (const index of shape)
    if (index < 0 || index >= shapes.length)
      fail("shape-index", `packed.shape names shape ${index} of ${shapes.length}`);
  for (const value of transforms)
    if (!Number.isFinite(value)) fail("non-finite", `packed.transforms contains ${value}`);
  Object.freeze(shapes);
  Object.freeze(packed);
}

export function packedToJson<Shape, ShapeJson>(
  { shapes, shape, transforms }: PackedCopiesOf<Shape>,
  shapeToJson: (shape: Shape) => ShapeJson,
): PackedCopiesJsonOf<ShapeJson> {
  return {
    shapes: shapes.map(shapeToJson),
    shape: Array.from(shape),
    transforms: Array.from(transforms),
  };
}

export function packedFromJson<Shape, ShapeJson extends { readonly packed?: unknown }>(
  value: PackedCopiesJsonOf<ShapeJson>,
  shapeFromJson: (shape: ShapeJson) => Shape,
): PackedCopiesOf<Shape> {
  if (typeof value !== "object" || value === null || !Array.isArray(value.shapes))
    fail("data", "packed must be an object with shapes, shape and transforms");
  const { shape, transforms } = value;
  // Checked before the typed arrays are made: they would round or wrap a bad value.
  if (!Array.isArray(shape) || !shape.every((item) => Number.isSafeInteger(item) && item >= 0 && item < value.shapes.length))
    fail("shape-index", `packed.shape must be a list of indices into its ${value.shapes.length} shapes`);
  if (!Array.isArray(transforms) || !transforms.every((item) => Number.isFinite(item)))
    fail("transforms", "packed.transforms must be a list of finite numbers");
  return {
    shapes: value.shapes.map((item: ShapeJson) => {
      // Refused before it is read, so that nesting cannot recurse.
      if (item?.packed !== undefined) fail("nested", "a packed shape holds packed copies itself; unpack it first");
      return shapeFromJson(item);
    }),
    shape: Int32Array.from(shape),
    transforms: Float64Array.from(transforms),
  };
}
