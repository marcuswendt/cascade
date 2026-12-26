import type { DefinitionNodeRegistration } from "../../types.js";
import { circleDefinition, rectangleDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const rectangleRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("Rectangle"),
  definition: rectangleDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./generatorsExecute.js")).executeRectangle,
} satisfies DefinitionNodeRegistration<typeof rectangleDefinition>;

export const circleRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("Circle"),
  definition: circleDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./generatorsExecute.js")).executeCircle,
} satisfies DefinitionNodeRegistration<typeof circleDefinition>;

export { circleDefinition, rectangleDefinition } from "./definitions.js";
