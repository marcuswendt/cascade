import type { DefinitionNodeRegistration } from "../../types.js";
import { mergeDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const mergeRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("Merge"),
  definition: mergeDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./mergeExecute.js")).executeMerge,
} satisfies DefinitionNodeRegistration<typeof mergeDefinition>;

export { mergeDefinition } from "./definitions.js";
