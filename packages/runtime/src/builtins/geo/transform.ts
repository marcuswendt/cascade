import type { DefinitionNodeRegistration } from "../../types.js";
import { transformDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const transformRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("Transform"),
  definition: transformDefinition,
  // Loaded on the first cook, so the 3D code stays out of Studio's first paint.
  loadExecute: async () => (await import("./transformExecute.js")).executeTransform,
} satisfies DefinitionNodeRegistration<typeof transformDefinition>;

export { transformDefinition } from "./definitions.js";
