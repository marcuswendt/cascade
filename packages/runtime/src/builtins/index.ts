import type { DefinitionNodeRegistration } from "../types.js";
import { animNodeRegistrations } from "./anim/index.js";
import { assertNodeRegistrations } from "./assert/index.js";
import { audioNodeRegistrations } from "./audio/index.js";
import { coreNodeRegistrations } from "./core/index.js";
import { genNodeRegistrations } from "./gen/index.js";
import { geoNodeRegistrations } from "./geo/index.js";
import { imageNodeRegistrations } from "./image/index.js";
import { mathNodeRegistrations } from "./math/index.js";
import { popNodeRegistrations } from "./pop/index.js";
import { sceneNodeRegistrations } from "./scene/index.js";
import { videoNodeRegistrations } from "./video/index.js";

/**
 * Every reserved built-in, in one list, so that a caller does not have to know
 * how many namespaces there are. `cascade.core.*` is structural and routing,
 * `cascade.geo.*` is the geometry set, and `cascade.pop.*` is the particle
 * set — which speaks the same `geometry` type as `geo`, so any of its outputs
 * fits any geometry node's input. `cascade.scene.*` is the assembly: geometry
 * plus a viewpoint plus lights, which is what the Viewer's 3D mode renders.
 * `cascade.image.*` makes and filters images, and `cascade.assert.*` fails a
 * run whose result is wrong. Those two load their bodies lazily: this list is
 * in Studio's first-paint bundle.
 */
export const builtinNodeRegistrations: readonly DefinitionNodeRegistration[] =
  Object.freeze([
    ...coreNodeRegistrations,
    ...geoNodeRegistrations,
    ...mathNodeRegistrations,
    ...popNodeRegistrations,
    ...sceneNodeRegistrations,
    ...imageNodeRegistrations,
    ...assertNodeRegistrations,
    ...genNodeRegistrations,
    ...animNodeRegistrations,
    ...videoNodeRegistrations,
    ...audioNodeRegistrations,
  ]);

const registrationsById = new Map(
  builtinNodeRegistrations.map((registration) => [
    registration.moduleId,
    registration,
  ]),
);

export function builtinNodeRegistration(
  moduleId: string,
): DefinitionNodeRegistration | undefined {
  return registrationsById.get(moduleId);
}
