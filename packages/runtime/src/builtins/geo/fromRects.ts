import type { NodeExecutionContext } from "@cascade/contracts";

import { rectsToGeometry } from "../../geometry/rects.js";
import type { DefinitionNodeRegistration } from "../../types.js";
import { fromRectsDefinition } from "./definitions.js";

export function executeFromRects(
  context: NodeExecutionContext<typeof fromRectsDefinition>,
): void {
  const incoming = context.inputs.rects;
  const origin = context.props.origin === "bottom-left" ? "bottom-left" : "top-left";
  const height = context.inputs.height ?? 0;
  // A raster conversion with no height is the one mistake worth refusing: it
  // produces a mirrored picture that looks plausible, and a silently upside
  // down poster is harder to notice than a red node.
  if (origin === "top-left" && height <= 0 && rectCount(incoming) > 0)
    throw new Error(
      "cascade.geo.FromRects needs the image height to flip raster rects — wire it, or set Origin to Bottom Left if the rects are already +Y up",
    );
  context.outputs.geometry.set(
    rectsToGeometry(incoming as never, { origin, height }),
  );
}

function rectCount(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  const rects = (value as { rects?: unknown })?.rects;
  return Array.isArray(rects) ? rects.length : 0;
}

export const fromRectsRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.geo.FromRects",
  definition: fromRectsDefinition,
  loadExecute: async () => executeFromRects,
} satisfies DefinitionNodeRegistration<typeof fromRectsDefinition>;
