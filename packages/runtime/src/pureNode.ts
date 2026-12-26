/**
 * Whether a node depends only on its inputs, props and seed, and needs nothing
 * from the host. Such a node's result can be reused (`pieceSignature.ts`), and
 * its loop can cook on another thread (`loopMove.ts`).
 */
import { CACHE_MODULE } from "./nodeCache.js";
import { readsBundleFields } from "./runtimeTopology.js";
import type { RuntimeNode } from "./runtimeTypes.js";

/**
 * Nodes that declare a capability and are still a function of their inputs.
 * Boolean declares `assets` only to reach the solid kernel; it reads no file.
 */
const PURE_DESPITE_CAPABILITY: ReadonlySet<string> = new Set(["cascade.geo.Boolean"]);

/** What is asked of a node here. A host that has not loaded the code yet may give its loader as `execute`. */
export type AskedNode = Pick<RuntimeNode, "id" | "moduleId" | "definition" | "props" | "bindings"> & { readonly execute?: unknown };

/** Why `node` is not a pure function, in a few plain words, or nothing when it is. */
export function whyNotPure(node: AskedNode): string | undefined {
  const { definition, moduleId } = node;
  if (!moduleId.startsWith("cascade.")) return "is a project node";
  if (moduleId === CACHE_MODULE) return "keeps its value on the host";
  if (!node.execute) return "has no code loaded";
  if (definition.runsOn !== "portable") return `runs only on the ${definition.runsOn}`;
  if (definition.capabilities?.length && !PURE_DESPITE_CAPABILITY.has(moduleId))
    return `uses the host's ${definition.capabilities.join(", ")}`;
  // A worker has no device: there it would draw another picture than on the page.
  if (definition.optionalCapabilities?.length) return `uses the host's ${definition.optionalCapabilities.join(", ")} when there is one`;
  if (definition.source || definition.ioBound) return "reads from outside the graph";
  if (definition.keys?.length) return "needs a key";
  if (definition.requires?.length) return "needs something installed";
  for (const ports of [definition.inputs, definition.outputs])
    for (const port of Object.values(ports ?? {})) {
      if (port.kind === "trigger") return "has a trigger";
      if (port.type === "texture") return "works on GPU textures";
    }
  return readsBundleFields(node) ? "reads bundle fields in an expression" : undefined;
}
