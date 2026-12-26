import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import * as controlDefinitions from "./controlDefinitions.js";
import { geoModuleId } from "./namespace.js";
import * as shapingDefinitions from "./shapingDefinitions.js";
import * as definitions from "./solidDefinitions.js";
import * as volumeDefinitions from "./volumeDefinitions.js";

const bodies = () => import("./solidExecutes.js");
const controls = () => import("./controlExecutes.js");
const shaping = () => import("./shapingExecutes.js");
const volumes = () => import("./volumeExecutes.js");

function lazy<D extends NodeDefinition>(
  name: string,
  definition: D,
  loadExecute: () => Promise<NodeExecute<D>>,
): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: geoModuleId(name), definition, loadExecute };
}

/** The solid-model nodes: generators, model import, normals, the check and booleans. */
export const solidNodeRegistrations = Object.freeze([
  lazy("Box", definitions.boxDefinition, async () => (await bodies()).executeBox),
  lazy("Sphere", definitions.sphereDefinition, async () => (await bodies()).executeSphere),
  lazy("Tube", definitions.tubeDefinition, async () => (await bodies()).executeTube),
  lazy("Torus", definitions.torusDefinition, async () => (await bodies()).executeTorus),
  lazy("Grid", definitions.gridDefinition, async () => (await bodies()).executeGrid),
  lazy("Normal", definitions.normalDefinition, async () => (await bodies()).executeNormal),
  lazy("MeshCheck", definitions.meshCheckDefinition, async () => (await bodies()).executeMeshCheck),
  lazy("Boolean", definitions.booleanDefinition, async () => (await bodies()).executeBoolean),
  lazy("ModelFile", definitions.modelFileDefinition, async () => (await import("./modelExecute.js")).executeModelFile),
] as DefinitionNodeRegistration[]);

/** The nodes that choose and edit parts of a geometry. */
export const controlNodeRegistrations = Object.freeze([
  lazy("Group", controlDefinitions.groupDefinition, async () => (await controls()).executeGroup),
  lazy("Delete", controlDefinitions.deleteDefinition, async () => (await controls()).executeDelete),
  lazy("Attribute", controlDefinitions.attributeDefinition, async () => (await controls()).executeAttribute),
  lazy("Material", controlDefinitions.materialDefinition, async () => (await controls()).executeMaterial),
  lazy("AttributePromote", controlDefinitions.attributePromoteDefinition, async () => (await controls()).executeAttributePromote),
  lazy("AttributeTransfer", controlDefinitions.attributeTransferDefinition, async () => (await controls()).executeAttributeTransfer),
  lazy("Resample", controlDefinitions.resampleDefinition, async () => (await controls()).executeResample),
  lazy("Fuse", controlDefinitions.fuseDefinition, async () => (await controls()).executeFuse),
  lazy("Clean", controlDefinitions.cleanDefinition, async () => (await controls()).executeClean),
  lazy("FillHoles", controlDefinitions.fillHolesDefinition, async () => (await controls()).executeFillHoles),
  lazy("Connectivity", controlDefinitions.connectivityDefinition, async () => (await controls()).executeConnectivity),
  lazy("Measure", controlDefinitions.measureDefinition, async () => (await controls()).executeMeasure),
  lazy("ForEach", controlDefinitions.forEachDefinition, async () => (await controls()).executeForEach),
  lazy("Piece", controlDefinitions.pieceDefinition, async () => (await controls()).executePiece),
  lazy("Loop", controlDefinitions.loopDefinition, async () => (await controls()).executeLoop),
  lazy("LoopPiece", controlDefinitions.loopPieceDefinition, async () => (await controls()).executeLoopPiece),
  lazy("LoopEnd", controlDefinitions.loopEndDefinition, async () => (await controls()).executeLoopEnd),
] as DefinitionNodeRegistration[]);

/** The nodes that give a geometry a new shape. */
export const shapingNodeRegistrations = Object.freeze([
  lazy("PolyExtrude", shapingDefinitions.polyExtrudeDefinition, async () => (await shaping()).executePolyExtrude),
  lazy("Revolve", shapingDefinitions.revolveDefinition, async () => (await shaping()).executeRevolve),
  lazy("Mirror", shapingDefinitions.mirrorDefinition, async () => (await shaping()).executeMirror),
  lazy("Clip", shapingDefinitions.clipDefinition, async () => (await shaping()).executeClip),
  lazy("Sweep", shapingDefinitions.sweepDefinition, async () => (await shaping()).executeSweep),
  lazy("Subdivide", shapingDefinitions.subdivideDefinition, async () => (await shaping()).executeSubdivide),
  lazy("Scatter", shapingDefinitions.scatterDefinition, async () => (await shaping()).executeScatter),
  lazy("Mountain", shapingDefinitions.mountainDefinition, async () => (await shaping()).executeMountain),
  lazy("Bend", shapingDefinitions.bendDefinition, async () => (await shaping()).executeBend),
  lazy("Twist", shapingDefinitions.twistDefinition, async () => (await shaping()).executeTwist),
  lazy("Taper", shapingDefinitions.taperDefinition, async () => (await shaping()).executeTaper),
  lazy("Ray", shapingDefinitions.rayDefinition, async () => (await shaping()).executeRay),
  lazy("Reduce", shapingDefinitions.reduceDefinition, async () => (await shaping()).executeReduce),
  lazy("Remesh", shapingDefinitions.remeshDefinition, async () => (await shaping()).executeRemesh),
] as DefinitionNodeRegistration[]);

/** The nodes that turn a solid into a volume, work on it, and turn it back into a solid. */
export const volumeNodeRegistrations = Object.freeze([
  lazy("MeshToVolume", volumeDefinitions.meshToVolumeDefinition, async () => (await volumes()).executeMeshToVolume),
  lazy("VolumeToMesh", volumeDefinitions.volumeToMeshDefinition, async () => (await volumes()).executeVolumeToMesh),
  lazy("VolumeReshape", volumeDefinitions.volumeReshapeDefinition, async () => (await volumes()).executeVolumeReshape),
  lazy("VolumeSmooth", volumeDefinitions.volumeSmoothDefinition, async () => (await volumes()).executeVolumeSmooth),
  lazy("VolumeCombine", volumeDefinitions.volumeCombineDefinition, async () => (await volumes()).executeVolumeCombine),
  lazy("ConvertVolume", volumeDefinitions.convertVolumeDefinition, async () => (await volumes()).executeConvertVolume),
  lazy("PointsToVolume", volumeDefinitions.pointsToVolumeDefinition, async () => (await volumes()).executePointsToVolume),
] as DefinitionNodeRegistration[]);
