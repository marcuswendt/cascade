import { emptyGeometry, type NodeExecutionContext, type VolumeClass } from "@cascade/contracts";

import { meshToVolume } from "../../geometry/meshToVolume.js";
import { reshapeVolume, smoothVolume, type ReshapeOperation, type ShellSide } from "../../geometry/reshapeVolume.js";
import type { SolidKernel } from "../../geometry/solidKernel.js";
import { volumeToMesh } from "../../geometry/volumeToMesh.js";
import type { meshToVolumeDefinition, volumeReshapeDefinition, volumeSmoothDefinition, volumeToMeshDefinition } from "./volumeDefinitions.js";

/** The volume nodes' bodies, loaded when one first cooks. */

export function executeMeshToVolume({ inputs, props, outputs }: NodeExecutionContext<typeof meshToVolumeDefinition>): void {
  if (!inputs.geometry) throw new Error("geometry/volume-input: The geometry input is not connected.");
  outputs.geometry.set(meshToVolume(inputs.geometry, {
    ...(props.sizeBy === "voxelSize" ? { voxelSize: inputs.voxelSize } : { divisions: inputs.divisions }),
    padding: inputs.padding,
    output: props.output as VolumeClass,
    ...(props.name ? { name: props.name } : {}),
  }));
}

export async function executeVolumeToMesh({ inputs, props, capabilities, outputs }: NodeExecutionContext<typeof volumeToMeshDefinition>): Promise<void> {
  const { solids } = capabilities.assets as typeof capabilities.assets & { readonly solids?: SolidKernel };
  if (!solids) throw new Error("geometry/solid-kernel: this host has no solid kernel, so VolumeToMesh cannot run here.");
  outputs.geometry.set(await volumeToMesh(solids, inputs.geometry ?? emptyGeometry(3), {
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
