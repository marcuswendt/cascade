import type { NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../types.js";

/**
 * The nodes that keep a volume, skip it and draw the rest (Render), or turn it
 * into something else (VolumeToMesh).
 * Every other node with a geometry input refuses one, so a new node is safe
 * until someone decides that it carries volumes too.
 */
const VOLUME_CARRIERS: ReadonlySet<string> = new Set([
  "cascade.geo.Transform",
  "cascade.geo.Merge",
  "cascade.geo.Delete",
  "cascade.geo.Group",
  "cascade.geo.Attribute",
  "cascade.geo.AttributePromote",
  "cascade.geo.ForEach",
  "cascade.geo.Piece",
  "cascade.geo.Loop",
  "cascade.geo.LoopPiece",
  "cascade.geo.LoopEnd",
  "cascade.geo.Render",
  "cascade.geo.VolumeToMesh",
  "cascade.geo.VolumeReshape",
  "cascade.geo.VolumeSmooth",
  "cascade.geo.VolumeCombine",
  "cascade.geo.ConvertVolume",
  "cascade.scene.Scene",
]);

function holdsVolume(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some(holdsVolume);
  const { kind, volumes } = value as { kind?: unknown; volumes?: unknown };
  return kind === "geometry" && volumes !== undefined;
}

/** The node's own execute, behind a check of its geometry inputs unless it is a carrier. */
export function refuseVolumes(
  { moduleId, definition }: DefinitionNodeRegistration,
  execute: NodeExecute,
): NodeExecute {
  if (VOLUME_CARRIERS.has(moduleId)) return execute;
  const ports = Object.entries(definition.inputs ?? {})
    .filter(([, input]) => input.kind === "data" && input.type === "geometry")
    .map(([name]) => name);
  if (ports.length === 0) return execute;
  return (context) => {
    const inputs = context.inputs as Readonly<Record<string, unknown>>;
    for (const port of ports)
      if (holdsVolume(inputs[port]))
        throw new Error(
          `${moduleId} cannot work on a volume (input "${port}"). Turn it into a mesh with cascade.geo.VolumeToMesh first.`,
        );
    return execute(context);
  };
}
