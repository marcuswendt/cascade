import type { DefinitionNodeRegistration } from "../../types.js";
import { gateKinds } from "../kindGate.js";
import { copyToPointsRegistration, unpackRegistration } from "./copyToPoints.js";
import { fromRectsRegistration } from "./fromRects.js";
export { fromRectsDefinition } from "./definitions.js";
import { circleRegistration, rectangleRegistration } from "./generators.js";
import { mergeRegistration } from "./merge.js";
import { renderRegistration } from "./render.js";
import { controlNodeRegistrations, shapingNodeRegistrations, solidNodeRegistrations, volumeNodeRegistrations } from "./solids.js";
import { svgExportRegistration } from "./svgExport.js";
import { transformRegistration } from "./transform.js";

/**
 * The geometry built-ins. The first six proved the format composes: two generators,
 * two operators, the instancer and the export.
 *
 * `Merge` and `CopyToPoints` are here rather than in a later batch because they
 * are the pair that fails loudly if the attribute model does not compose, so a
 * format mistake surfaces now rather than after twenty nodes are written against
 * it. `SvgExport` is here because it makes the result a file rather than an
 * assertion.
 *
 * The namespace lives in `namespace.ts`, once.
 */
export {
  circleRegistration,
  fromRectsRegistration,
  copyToPointsRegistration,
  mergeRegistration,
  rectangleRegistration,
  renderRegistration,
  svgExportRegistration,
  transformRegistration,
  unpackRegistration,
};
export { GEO_NAMESPACE, geoModuleId } from "./namespace.js";

export const geoNodeRegistrations: readonly DefinitionNodeRegistration[] =
  gateKinds([
    rectangleRegistration,
    circleRegistration,
    transformRegistration,
    mergeRegistration,
    copyToPointsRegistration,
    unpackRegistration,
    renderRegistration,
    svgExportRegistration,
    fromRectsRegistration,
    ...solidNodeRegistrations,
    ...controlNodeRegistrations,
    ...shapingNodeRegistrations,
    ...volumeNodeRegistrations,
  ]);

const registrationsById = new Map(
  geoNodeRegistrations.map((registration) => [
    registration.moduleId,
    registration,
  ]),
);

export function geoNodeRegistration(
  moduleId: string,
): DefinitionNodeRegistration | undefined {
  return registrationsById.get(moduleId);
}
