import {
  emptyGeometry,
  widenToVec3,
  type Geometry,
  type NodeExecutionContext,
  type Vec2,
} from "@cascade/contracts";

import { positionAttribute } from "../../geometry/attributes.js";
import { transformMatrix, type TransformParameters } from "../../geometry/matrix.js";
import { holdsSolidShape } from "../../geometry/packed.js";
import { transformGeometry } from "../../geometry/transform.js";
import { transform3DMatrix, transformGeometry3D, type RotateOrder } from "../../geometry/transform3d.js";
import { transformDefinition } from "./definitions.js";

/**
 * Transform SOP's parameters, by its names: translate, rotate, scale and pivot,
 * in Houdini's scale-rotate-translate order about the pivot. Rotation is in
 * degrees and counter-clockwise, because geometry is +Y up.
 *
 * The node was 2D first: translate, scale and pivot were `vec2` and rotate one
 * `float`. A graph that still sends those shapes, and sets nothing the 2D node
 * did not have, gets the 2D result to the last bit, on a 3-wide `P` too: z,
 * `N` and the winding are left alone.
 *
 * A volume is solid, so geometry holding one always takes the 3D path: a 2D
 * scale of 2 would stretch its voxels. Solid packed shapes are solid too, on
 * whatever points they stand, when the values are three-dimensional. The 2D
 * values leave their z alone, as they do the z of a 3-wide `P`.
 */
export function executeTransform({ inputs, props, outputs }: NodeExecutionContext<typeof transformDefinition>): void {
  const { uniformScale, ...given } = inputs;
  const geometry = inputs.geometry ?? emptyGeometry(2);
  const ports = transformDefinition.inputs;
  const flat = (geometry: Geometry, parameters: TransformParameters) =>
    outputs.geometry.set(transformGeometry(geometry, transformMatrix(parameters)));

  const inThree = (["translate", "rotate", "scale", "pivot"] as const).some((name) => {
    const value: unknown = given[name];
    return Array.isArray(value) && value.length === 3 && value.some((part, axis) => part !== ports[name].default[axis]);
  });
  if (!geometry.volumes && !inThree && uniformScale === 1 && props.rotateOrder === "xyz") {
    const { translate, rotate, scale, pivot } = given;
    // A three-long value here is the default, so its x and y are all it says.
    return flat(geometry, {
      translate: translate as unknown as Vec2,
      rotate: Array.isArray(rotate) && rotate.length === 3 ? 0 : (rotate as number),
      scale: scale as unknown as Vec2,
      pivot: pivot as unknown as Vec2,
    });
  }

  const translate = widenToVec3(given.translate, ports.translate.default);
  const rotate = widenToVec3(given.rotate, ports.rotate.default);
  const scale = widenToVec3(given.scale, ports.scale.default);
  const pivot = widenToVec3(given.pivot, ports.pivot.default);
  const matrix = transform3DMatrix({
    translate, rotate, scale, uniformScale, pivot, rotateOrder: props.rotateOrder as RotateOrder,
  });
  // 2D geometry is widened only by a transform that leaves its plane.
  const staysFlat = rotate[0] === 0 && rotate[1] === 0 && matrix[14] === 0;
  if (!geometry.volumes && !holdsSolidShape(geometry) && staysFlat && geometry.pointCount > 0 && positionAttribute(geometry).size === 2) {
    return flat(geometry, {
      translate: [translate[0], translate[1]],
      rotate: rotate[2],
      scale: [scale[0] * uniformScale, scale[1] * uniformScale],
      pivot: [pivot[0], pivot[1]],
    });
  }
  outputs.geometry.set(transformGeometry3D(geometry, matrix));
}
