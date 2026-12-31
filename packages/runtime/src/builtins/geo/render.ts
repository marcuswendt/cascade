import type { DefinitionNodeRegistration } from "../../types.js";
import { renderDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const renderRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("Render"),
  definition: renderDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./renderExecute.js")).executeRender,
} satisfies DefinitionNodeRegistration<typeof renderDefinition>;

export { renderDefinition } from "./definitions.js";
