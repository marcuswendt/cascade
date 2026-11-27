import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import {
  easeDefinition, keyframesDefinition, sequenceDefinition, textAnimateDefinition, wiggleDefinition,
} from "./definitions.js";

/**
 * `cascade.anim.*`: the optional animation library (declare "anim" in
 * cascade.json `libraries`). Bodies load lazily, as in the image library.
 */
export * from "./definitions.js";

function lazy<D extends NodeDefinition>(name: string, definition: D, load: () => Promise<NodeExecute<D>>): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: `cascade.anim.${name}`, definition, loadExecute: load };
}

export const keyframesRegistration = lazy("Keyframes", keyframesDefinition, async () => (await import("./execute.js")).executeKeyframes);
export const easeRegistration = lazy("Ease", easeDefinition, async () => (await import("./execute.js")).executeEase);
export const wiggleRegistration = lazy("Wiggle", wiggleDefinition, async () => (await import("./execute.js")).executeWiggle);
export const textAnimateRegistration = lazy("TextAnimate", textAnimateDefinition, async () => (await import("./execute.js")).executeTextAnimate);
export const sequenceRegistration = lazy("Sequence", sequenceDefinition, async () => (await import("./execute.js")).executeSequence);

export const animNodeRegistrations: readonly DefinitionNodeRegistration[] =
  Object.freeze([
    keyframesRegistration,
    easeRegistration,
    wiggleRegistration,
    textAnimateRegistration,
    sequenceRegistration,
  ] as DefinitionNodeRegistration[]);
