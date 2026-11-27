import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import { fadeDefinition, loudnessDefinition, mixDefinition, muxDefinition, sourceDefinition } from "./definitions.js";

/**
 * `cascade.audio.*`: the optional audio library (cascade.json `libraries`:
 * ["audio"]). It shares ffmpeg plumbing with the video library (declared as
 * `dependsOn` in library.json). Bodies load behind a dynamic import.
 */
export const AUDIO_NAMESPACE = "cascade.audio.";

export * from "./definitions.js";

function lazy<D extends NodeDefinition>(
  name: string,
  definition: D,
  load: () => Promise<NodeExecute<D>>,
): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: `${AUDIO_NAMESPACE}${name}`, definition, loadExecute: load };
}

export const audioNodeRegistrations: readonly DefinitionNodeRegistration[] = Object.freeze([
  lazy("Source", sourceDefinition, async () => (await import("./nodes.js")).executeSource),
  lazy("Mix", mixDefinition, async () => (await import("./nodes.js")).executeMix),
  lazy("Fade", fadeDefinition, async () => (await import("./nodes.js")).executeFade),
  lazy("Loudness", loudnessDefinition, async () => (await import("./nodes.js")).executeLoudness),
  lazy("Mux", muxDefinition, async () => (await import("./nodes.js")).executeMux),
] as DefinitionNodeRegistration[]);
