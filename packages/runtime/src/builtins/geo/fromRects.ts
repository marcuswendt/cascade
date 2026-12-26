import type { DefinitionNodeRegistration } from "../../types.js";
import { fromRectsDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const fromRectsRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("FromRects"),
  definition: fromRectsDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./fromRectsExecute.js")).executeFromRects,
} satisfies DefinitionNodeRegistration<typeof fromRectsDefinition>;
