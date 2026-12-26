import {
  emptyGeometry,
  isStringAttribute,
  POSITION_ATTRIBUTE,
  type AnyAttribute,
  type Geometry,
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
  setAttribute,
} from "./attributes.js";
import { PLACING_ATTRIBUTES, targetMatrices } from "./copy3d.js";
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
  const place = width === 3 ? inSpace(source, target, orient) : flat(source, target, orient);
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

  const copies: Geometry[] = [];
  for (const index of indices) {
    let copy = place(index);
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

type Place = (index: number) => Geometry;

function inSpace(source: Geometry, target: Geometry, orient: boolean): Place {
  const matrix = targetMatrices(target, orient);
  return (index) => transformGeometry3D(source, matrix(index));
}

function flat(source: Geometry, target: Geometry, orient: boolean): Place {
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
    return transformGeometry(
      source,
      transformMatrix({
        translate: [position[0], position[1]],
        rotate,
        scale: [scale, scale],
      }),
    );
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
