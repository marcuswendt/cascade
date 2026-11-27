import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import { blenderDefinition, modelDefinition } from "./definitions.js";

/**
 * `cascade.gen.*`: the optional generators library (declare "gen" in
 * cascade.json `libraries`). Bodies load lazily, as in the image library.
 */
export * from "./definitions.js";

function lazy<D extends NodeDefinition>(name: string, definition: D, load: () => Promise<NodeExecute<D>>): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: `cascade.gen.${name}`, definition, loadExecute: load };
}

export const modelRegistration = lazy("Model", modelDefinition, async () => (await import("./execute.js")).executeModel);
export const blenderRegistration = lazy("Blender", blenderDefinition, async () => (await import("./execute.js")).executeBlender);

export const genNodeRegistrations: readonly DefinitionNodeRegistration[] =
  Object.freeze([modelRegistration, blenderRegistration] as DefinitionNodeRegistration[]);
