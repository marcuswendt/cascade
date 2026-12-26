import { emptyGeometry, type NodeExecutionContext, type VolumeClass } from "@cascade/contracts";

import { combineVolumes } from "../../geometry/combineVolumes.js";
import { convertVolume } from "../../geometry/convertVolume.js";
import { meshToVolume } from "../../geometry/meshToVolume.js";
import { pointsToVolume } from "../../geometry/pointsToVolume.js";
import { reshapeVolume, smoothVolume, type ReshapeOperation, type ShellSide } from "../../geometry/reshapeVolume.js";
import type { SolidOperation } from "../../geometry/solidKernel.js";
import { volumeToMesh } from "../../geometry/volumeToMesh.js";
import type { convertVolumeDefinition, meshToVolumeDefinition, pointsToVolumeDefinition, volumeCombineDefinition, volumeReshapeDefinition, volumeSmoothDefinition, volumeToMeshDefinition } from "./volumeDefinitions.js";

/** The volume nodes' bodies, loaded when one first cooks. */

/** What the nodes that make a volume ask about its grid. */
function gridOptions(
  { voxelSize, divisions, padding }: { readonly voxelSize: number; readonly divisions: number; readonly padding: number },
  { sizeBy, output, name }: { readonly sizeBy: string; readonly output: string; readonly name: string },
) {
  return {
    ...(sizeBy === "voxelSize" ? { voxelSize } : { divisions }),
    padding,
    output: output as VolumeClass,
    ...(name ? { name } : {}),
  };
}

export function executeMeshToVolume({ inputs, props, outputs }: NodeExecutionContext<typeof meshToVolumeDefinition>): void {
  if (!inputs.geometry) throw new Error("geometry/volume-input: The geometry input is not connected.");
  outputs.geometry.set(meshToVolume(inputs.geometry, gridOptions(inputs, props)));
}

export function executeVolumeToMesh({ inputs, props, outputs }: NodeExecutionContext<typeof volumeToMeshDefinition>): void {
  outputs.geometry.set(volumeToMesh(inputs.geometry ?? emptyGeometry(3), {
    isovalue: inputs.isovalue,
    fogIsovalue: inputs.fogIsovalue,
    name: props.name,
  }));
}

export function executeVolumeReshape({ inputs, props, outputs }: NodeExecutionContext<typeof volumeReshapeDefinition>): void {
  outputs.geometry.set(reshapeVolume(inputs.geometry ?? emptyGeometry(3), {
    operation: props.operation as ReshapeOperation,
    distance: inputs.distance,
    thickness: inputs.thickness,
    side: props.side as ShellSide,
    name: props.name,
  }));
}

export function executeVolumeSmooth({ inputs, props, outputs }: NodeExecutionContext<typeof volumeSmoothDefinition>): void {
  outputs.geometry.set(smoothVolume(inputs.geometry ?? emptyGeometry(3), { radius: inputs.radius, name: props.name }));
}

export function executeVolumeCombine({ inputs, props, outputs }: NodeExecutionContext<typeof volumeCombineDefinition>): void {
  if (!inputs.a || !inputs.b) throw new Error(`geometry/volume-combine-input: Input ${inputs.a ? "B" : "A"} is not connected.`);
  outputs.geometry.set(combineVolumes(inputs.a, inputs.b, {
    operation: props.operation as SolidOperation,
    blend: inputs.blend,
    name: props.name,
  }));
}

export function executeConvertVolume({ inputs, props, outputs }: NodeExecutionContext<typeof convertVolumeDefinition>): void {
  outputs.geometry.set(convertVolume(inputs.geometry ?? emptyGeometry(3), {
    to: props.to as VolumeClass,
    falloff: inputs.falloff,
    threshold: inputs.threshold,
    name: props.name,
  }));
}

export function executePointsToVolume({ inputs, props, outputs }: NodeExecutionContext<typeof pointsToVolumeDefinition>): void {
  outputs.geometry.set(pointsToVolume(inputs.geometry ?? emptyGeometry(3), {
    radius: inputs.radius,
    blend: inputs.blend,
    ...gridOptions(inputs, props),
  }));
}
