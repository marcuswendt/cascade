import {
  createGeometry,
  emptyGeometry,
  isStringAttribute,
  POSITION_ATTRIBUTE,
  PRIMITIVE_KINDS,
  type AnyAttribute,
  type AttributeSet,
  type Geometry,
  type Mat3,
  type Mat4,
} from "@cascade/contracts";

import {
  createAttribute,
  createStringAttribute,
  geometryError,
  getPosition,
  numericAttribute,
  positionSize,
  readComponent,
  readElement,
  readString,
  removeAttribute,
  setAttribute,
} from "./attributes.js";
import { PLACING_ATTRIBUTES, targetMatrices } from "./copy3d.js";
import { gatherAttributes } from "./delete.js";
import { groupIndices, groupMask } from "./groups.js";
import { transformMatrix } from "./matrix.js";
import { mergeGeometries } from "./merge.js";
import { holdsSolidShape } from "./packed.js";
import { transformGeometry } from "./transform.js";
import { transformGeometry3D } from "./transform3d.js";

/**
 * Copy to Points: one geometry instanced onto every point of another.
 *
 * This is the node a generative composition actually comes from, and it is the
 * second half of the argument for a generic attribute table. It is written
 * entirely as transform-then-merge over the existing operations, which is the
 * point: it invents no attribute handling of its own, so it composes with any
 * attribute a later node invents and cannot drop one it has never heard of.
 * Because a cubic Bézier is affine-invariant, it is also exactly right on a
 * curve without knowing that a curve is what it is copying.
 *
 * Houdini's conventions, followed rather than reinvented: `pscale` scales each
 * copy, `N` orients it, and the copies carry a `copynum` primitive attribute
 * recording which target point they came from.
 *
 * The source's `P` decides the dimension. A 2-wide source stays flat on any
 * target: x and y only, its +X along `N`. A 3-wide source is placed in space by
 * every instancing attribute (see `targetMatrices`), its +Z along `N`, and a
 * 2-wide `N` is then a direction in the XY plane. Packed copies of a solid shape
 * are solid too, on 2-wide points as well.
 *
 * Packed copies in the source are placed as they are, so the result is one level
 * of packed copies, never copies of copies.
 *
 * With `pack` the source is not copied at all: the result is one packed copy per
 * target point, all sharing it. `unpack` then gives what this gives without.
 */
export interface CopyToPointsOptions {
  /** Restrict to a target point group. Houdini's "Target Group". */
  readonly targetGroup?: string;
  /**
   * Read `pscale` and `N`, and in 3D the other instancing attributes, from the
   * target points. Houdini's "Transform Using Target Point Orientations", and
   * the reason `N` is a direction rather than an angle: it is the attribute a
   * Scatter or a Resample already writes.
   */
  readonly useTargetOrientations?: boolean;
  /**
   * Carry the target's point attributes onto the points of each copy, where the
   * source does not already carry a name of its own. In 3D the attributes that
   * place a copy stay behind, as in Houdini. Source wins on a collision,
   * because the copy's own values describe the copy.
   */
  readonly transferTargetAttributes?: boolean;
  /** Primitive attribute recording the target point index; "" disables it. */
  readonly copyNumberAttribute?: string;
  /**
   * Place one shared source instead of copying it. Houdini's "Pack and
   * Instance". A source that holds packed copies is placed as without this.
   */
  readonly pack?: boolean;
}

export function copyToPoints(
  source: Geometry,
  target: Geometry,
  options: CopyToPointsOptions = {},
): Geometry {
  const width = positionSize(source) === 3 || holdsSolidShape(source) ? 3 : 2;
  const selection =
    options.targetGroup === undefined || options.targetGroup === ""
      ? undefined
      : (groupMask(target, "point", options.targetGroup) ??
        geometryError(
          "missing-group",
          `point group ${options.targetGroup} is not present on the target`,
        ));
  const indices =
    selection === undefined
      ? range(target.pointCount)
      : groupIndices(selection);
  if (indices.length === 0 || source.pointCount === 0)
    return emptyGeometry(width);

  const orient = options.useTargetOrientations ?? true;
  const matrix = width === 3 ? targetMatrices(target, orient) : flatMatrices(target, orient);
  const move = width === 3 ? transformGeometry3D : transformGeometry;
  const copyNumber = options.copyNumberAttribute ?? "copynum";
  const transfer =
    (options.transferTargetAttributes ?? true)
      ? Object.keys(target.point).filter(
          (name) =>
            name !== POSITION_ATTRIBUTE &&
            !(width === 3 && PLACING_ATTRIBUTES.has(name)) &&
            !Object.prototype.hasOwnProperty.call(source.point, name),
        )
      : [];
  if (options.pack && !source.packed) {
    const carried = Object.fromEntries(transfer.map((name) => [name, target.point[name]!]));
    return packedCopies(source, indices, matrix, {
      width,
      copyNumber,
      point: gatherAttributes(carried, indices, target.pointCount),
    });
  }

  const copies: Geometry[] = [];
  for (const index of indices) {
    let copy = move(source, matrix(index) as Mat4);
    if (copyNumber !== "")
      copy = setAttribute(copy, "primitive", copyNumber, {
        storage: "i32",
        size: 1,
        data: new Int32Array(copy.primitiveCount).fill(index),
      });
    for (const name of transfer)
      copy = setAttribute(
        copy,
        "point",
        name,
        spread(target.point[name]!, index, copy.pointCount),
      );
    copies.push(copy);
  }
  return mergeGeometries(copies);
}

/**
 * One packed copy of `source` for each target point in `indices`: its matrix
 * is split into the place, which is the copy's point, and the 3x3.
 */
function packedCopies(
  source: Geometry,
  indices: readonly number[],
  matrix: (index: number) => Mat3 | Mat4,
  { width, copyNumber, point }: { readonly width: 2 | 3; readonly copyNumber: string; readonly point: AttributeSet },
): Geometry {
  const count = indices.length;
  const position = new Float64Array(count * width);
  const transforms = new Float64Array(count * 9);
  indices.forEach((index, entry) => {
    const m = matrix(index) as readonly number[];
    const stride = width + 1;
    for (let row = 0; row < width; row += 1) {
      position[entry * width + row] = m[width * stride + row]!;
      for (let column = 0; column < width; column += 1)
        transforms[entry * 9 + column * 3 + row] = m[column * stride + row]!;
    }
    // A flat copy leaves z alone, as a mat3 does everywhere else.
    if (width === 2) transforms[entry * 9 + 8] = 1;
  });
  // The copy's number replaces one the source was given by an earlier copy, and
  // a shape's own attributes win when it is unpacked, so it leaves its own here.
  const shape = copyNumber === "" ? source : removeAttribute(source, "primitive", copyNumber);
  return createGeometry({
    pointCount: count,
    point: { ...point, [POSITION_ATTRIBUTE]: { storage: "f64", size: width, data: position } },
    primitive: copyNumber === "" ? {} : { [copyNumber]: { storage: "i32", size: 1, data: Int32Array.from(indices) } },
    detail: source.detail,
    topology: {
      vertexPoints: Int32Array.from({ length: count }, (_, entry) => entry),
      offsets: Int32Array.from({ length: count + 1 }, (_, entry) => entry),
      kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf("packed")),
      closed: new Uint8Array(count),
    },
    packed: { shapes: [shape], shape: new Int32Array(count), transforms },
  });
}

/** Where a flat copy goes: `pscale` and `N` in the plane, then the place. */
function flatMatrices(target: Geometry, orient: boolean): (index: number) => Mat3 {
  const pscale = orient
    ? numericAttribute(target.point.pscale, "point.pscale", [1])
    : undefined;
  const normal = orient
    ? numericAttribute(target.point.N, "point.N", [2, 3])
    : undefined;
  return (index) => {
    const position = getPosition(target, index);
    const scale = pscale === undefined ? 1 : readComponent(pscale, index);
    const rotate =
      normal === undefined
        ? 0
        : (Math.atan2(
            readComponent(normal, index, 1),
            readComponent(normal, index, 0),
          ) *
            180) /
          Math.PI;
    return transformMatrix({
      translate: [position[0], position[1]],
      rotate,
      scale: [scale, scale],
    });
  };
}

function range(count: number): number[] {
  const indices = new Array<number>(count);
  for (let index = 0; index < count; index += 1) indices[index] = index;
  return indices;
}

/** One element of a target attribute, repeated across a copy's points. */
function spread(
  attribute: AnyAttribute,
  index: number,
  count: number,
): AnyAttribute {
  if (isStringAttribute(attribute))
    return createStringAttribute(
      new Array<string>(count).fill(readString(attribute, index)),
    );
  return createAttribute(
    count,
    attribute.size,
    attribute.storage,
    readElement(attribute, index),
  );
}
