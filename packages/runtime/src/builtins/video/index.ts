import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import {
  concatDefinition,
  crossfadeDefinition,
  encodeDefinition,
  frameDefinition,
  framesDefinition,
  gifDefinition,
  loopDefinition,
  perFrameDefinition,
  retimeDefinition,
  sourceDefinition,
  trimDefinition,
} from "./definitions.js";

/**
 * `cascade.video.*`: the optional video library (cascade.json `libraries`:
 * ["video"]). Declarations are small and sit in Studio's first-paint bundle;
 * bodies (which drive ffmpeg through the `shell` capability) load behind a
 * dynamic import the first time a node of that kind cooks.
 */
export const VIDEO_NAMESPACE = "cascade.video.";

export * from "./definitions.js";

function lazy<D extends NodeDefinition>(
  name: string,
  definition: D,
  load: () => Promise<NodeExecute<D>>,
): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: `${VIDEO_NAMESPACE}${name}`, definition, loadExecute: load };
}

export const videoNodeRegistrations: readonly DefinitionNodeRegistration[] = Object.freeze([
  lazy("Source", sourceDefinition, async () => (await import("./nodes.js")).executeSource),
  lazy("Frame", frameDefinition, async () => (await import("./nodes.js")).executeFrame),
  lazy("Frames", framesDefinition, async () => (await import("./nodes.js")).executeFrames),
  lazy("Trim",trimDefinition, async () => (await import("./nodes.js")).executeTrim),
  lazy("Concat", concatDefinition, async () => (await import("./nodes.js")).executeConcat),
  lazy("Crossfade", crossfadeDefinition, async () => (await import("./nodes.js")).executeCrossfade),
  lazy("Retime", retimeDefinition, async () => (await import("./nodes.js")).executeRetime),
  lazy("Loop", loopDefinition, async () => (await import("./nodes.js")).executeLoop),
  lazy("Gif", gifDefinition, async () => (await import("./nodes.js")).executeGif),
  lazy("PerFrame", perFrameDefinition, async () => (await import("./nodes.js")).executePerFrame),
  lazy("Encode", encodeDefinition, async () => (await import("./encode.js")).executeEncode),
] as DefinitionNodeRegistration[]);
