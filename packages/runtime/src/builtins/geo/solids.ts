import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import {
  attributeDefinition,
  attributePromoteDefinition,
  attributeTransferDefinition,
  deleteDefinition,
  groupDefinition,
  resampleDefinition,
} from "./controlDefinitions.js";
import { geoModuleId } from "./namespace.js";
import * as definitions from "./solidDefinitions.js";

const bodies = () => import("./solidExecutes.js");
const controls = () => import("./controlExecutes.js");

function lazy<D extends NodeDefinition>(
  name: string,
  definition: D,
  loadExecute: () => Promise<NodeExecute<D>>,
): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: geoModuleId(name), definition, loadExecute };
}

/** The solid-model nodes: generators, normals and the check. */
export const solidNodeRegistrations = Object.freeze([
  lazy("Box", definitions.boxDefinition, async () => (await bodies()).executeBox),
  lazy("Sphere", definitions.sphereDefinition, async () => (await bodies()).executeSphere),
  lazy("Tube", definitions.tubeDefinition, async () => (await bodies()).executeTube),
  lazy("Torus", definitions.torusDefinition, async () => (await bodies()).executeTorus),
  lazy("Grid", definitions.gridDefinition, async () => (await bodies()).executeGrid),
  lazy("Normal", definitions.normalDefinition, async () => (await bodies()).executeNormal),
  lazy("MeshCheck", definitions.meshCheckDefinition, async () => (await bodies()).executeMeshCheck),
  lazy("Boolean", definitions.booleanDefinition, async () => (await bodies()).executeBoolean),
] as DefinitionNodeRegistration[]);

/** The nodes that choose and edit parts of a geometry. */
export const controlNodeRegistrations = Object.freeze([
  lazy("Group", groupDefinition, async () => (await controls()).executeGroup),
  lazy("Delete", deleteDefinition, async () => (await controls()).executeDelete),
  lazy("Attribute", attributeDefinition, async () => (await controls()).executeAttribute),
  lazy("AttributePromote", attributePromoteDefinition, async () => (await controls()).executeAttributePromote),
  lazy("AttributeTransfer", attributeTransferDefinition, async () => (await controls()).executeAttributeTransfer),
  lazy("Resample", resampleDefinition, async () => (await controls()).executeResample),
] as DefinitionNodeRegistration[]);
