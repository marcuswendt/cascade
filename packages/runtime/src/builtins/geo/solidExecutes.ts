import type { NodeExecutionContext } from "@cascade/contracts";
import { emptyGeometry } from "@cascade/contracts";

import { booleanGeometry } from "../../geometry/boolean.js";
import { analyseMesh, requireSolid } from "../../geometry/meshCheck.js";
import { computeNormals, type NormalOptions } from "../../geometry/normals.js";
import type { SolidKernel, SolidOperation } from "../../geometry/solidKernel.js";
import {
  boxGeometry,
  gridGeometry,
  sphereGeometry,
  torusGeometry,
  tubeGeometry,
  type GridPlane,
  type SolidAxis,
} from "../../geometry/solids.js";
import { transform3DMatrix, transformGeometry3D, type RotateOrder } from "../../geometry/transform3d.js";
import type {
  booleanDefinition,
  boxDefinition,
  gridDefinition,
  meshCheckDefinition,
  normalDefinition,
  sphereDefinition,
  torusDefinition,
  transform3DDefinition,
  tubeDefinition,
} from "./solidDefinitions.js";

/** The solid-model nodes' bodies, loaded when one first cooks. */

export function executeBox({ inputs, outputs }: NodeExecutionContext<typeof boxDefinition>): void {
  outputs.geometry.set(boxGeometry(inputs));
}

export function executeSphere({ inputs, props, outputs }: NodeExecutionContext<typeof sphereDefinition>): void {
  outputs.geometry.set(sphereGeometry({ ...inputs, axis: props.axis as SolidAxis }));
}

export function executeTube({ inputs, props, outputs }: NodeExecutionContext<typeof tubeDefinition>): void {
  outputs.geometry.set(tubeGeometry({ ...inputs, axis: props.axis as SolidAxis, caps: props.caps }));
}

export function executeTorus({ inputs, props, outputs }: NodeExecutionContext<typeof torusDefinition>): void {
  outputs.geometry.set(torusGeometry({ ...inputs, axis: props.axis as SolidAxis }));
}

export function executeGrid({ inputs, props, outputs }: NodeExecutionContext<typeof gridDefinition>): void {
  outputs.geometry.set(gridGeometry({ ...inputs, plane: props.plane as GridPlane }));
}

export function executeTransform3D({ inputs, props, outputs }: NodeExecutionContext<typeof transform3DDefinition>): void {
  const { geometry, ...parameters } = inputs;
  outputs.geometry.set(
    transformGeometry3D(
      geometry ?? emptyGeometry(3),
      transform3DMatrix({ ...parameters, rotateOrder: props.rotateOrder as RotateOrder }),
    ),
  );
}

export function executeNormal({ inputs, props, outputs }: NodeExecutionContext<typeof normalDefinition>): void {
  outputs.geometry.set(
    computeNormals(inputs.geometry ?? emptyGeometry(3), {
      ...props,
      cuspAngle: inputs.cuspAngle,
    } as NormalOptions),
  );
}

export function executeMeshCheck({ inputs, props, outputs }: NodeExecutionContext<typeof meshCheckDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  const { partOfPrimitive: _index, parts, ...report } = props.requireSolid
    ? requireSolid(geometry, "The geometry")
    : analyseMesh(geometry);
  outputs.geometry.set(geometry);
  outputs.solid.set(report.solid);
  outputs.volume.set(report.volume ?? 0);
  outputs.parts.set(parts.length);
  outputs.report.set({
    ...report,
    parts: parts.length,
    cavities: parts.filter((part) => part.cavity).length,
  });
}

export async function executeBoolean({ inputs, props, capabilities, outputs }: NodeExecutionContext<typeof booleanDefinition>): Promise<void> {
  const { solids } = capabilities.assets as typeof capabilities.assets & { readonly solids?: SolidKernel };
  if (!solids) throw new Error("geometry/solid-kernel: this host has no solid kernel, so Boolean cannot run here.");
  if (!inputs.a || !inputs.b) throw new Error(`geometry/boolean-input: Input ${inputs.a ? "B" : "A"} is not connected.`);
  outputs.geometry.set(await booleanGeometry(solids, props.operation as SolidOperation, inputs.a, inputs.b, props.cutGroup));
}
