import type { DefinitionNodeRegistration } from "../../types.js";
import { copyToPointsDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const copyToPointsRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("CopyToPoints"),
  definition: copyToPointsDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./copyToPointsExecute.js")).executeCopyToPoints,
} satisfies DefinitionNodeRegistration<typeof copyToPointsDefinition>;

export { copyToPointsDefinition } from "./definitions.js";
