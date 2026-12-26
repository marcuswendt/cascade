import type { DefinitionNodeRegistration } from "../../types.js";
import { svgExportDefinition } from "./definitions.js";
import { geoModuleId } from "./namespace.js";

export const svgExportRegistration = {
  kind: "definition-v1",
  moduleId: geoModuleId("SvgExport"),
  definition: svgExportDefinition,
  // Loaded on the first cook, so geometry code stays out of Studio's first paint.
  loadExecute: async () => (await import("./svgExportExecute.js")).executeSvgExport,
} satisfies DefinitionNodeRegistration<typeof svgExportDefinition>;

export { svgExportDefinition } from "./definitions.js";
