import type { Geometry, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../types.js";

/** These hand every primitive on whole, whatever kind it is. */
const CARRY_BOTH = [
  "cascade.geo.Transform",
  "cascade.geo.Merge",
  "cascade.geo.Delete",
  "cascade.geo.Group",
  "cascade.geo.Attribute",
  "cascade.geo.Material",
  "cascade.geo.AttributePromote",
  "cascade.geo.ForEach",
  "cascade.geo.Piece",
  "cascade.geo.Loop",
  "cascade.geo.LoopPiece",
  "cascade.geo.LoopEnd",
  "cascade.scene.Scene",
];

interface Kind {
  readonly heldBy: (geometry: Geometry) => boolean;
  /**
   * The nodes that keep this kind, skip it and draw the rest, or turn it into
   * something else: a module id, or `id.port` for one input alone. Every other
   * geometry or scene input refuses it, so a new node is safe until someone
   * decides that it carries this kind too.
   */
  readonly carriers: ReadonlySet<string>;
  readonly name: string;
  readonly advice: string;
}

const KINDS: readonly Kind[] = [
  {
    heldBy: ({ volumes }) => volumes !== undefined,
    carriers: new Set([
      ...CARRY_BOTH,
      "cascade.core.Camera",
      "cascade.geo.Render",
      "cascade.geo.VolumeToMesh",
      "cascade.geo.VolumeReshape",
      "cascade.geo.VolumeSmooth",
      "cascade.geo.VolumeCombine",
      "cascade.geo.ConvertVolume",
      "cascade.geo.Unpack",
    ]),
    name: "a volume",
    advice: "Turn it into a mesh with cascade.geo.VolumeToMesh first.",
  },
  {
    heldBy: ({ packed }) => packed !== undefined,
    carriers: new Set([...CARRY_BOTH, "cascade.geo.CopyToPoints.source", "cascade.core.Camera", "cascade.geo.Render", "cascade.geo.Unpack"]),
    name: "packed copies",
    advice: "Turn them into ordinary geometry with cascade.geo.Unpack first.",
  },
];

/** Whether a geometry, a scene or a list of either holds the kind. */
function holds(value: unknown, heldBy: Kind["heldBy"]): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some((item) => holds(item, heldBy));
  if ((value as { kind?: unknown }).kind === "geometry") return heldBy(value as Geometry);
  const { geometry } = value as { geometry?: unknown };
  return Array.isArray(geometry) && holds(geometry, heldBy);
}

/** The node's own execute, behind a check of each geometry or scene input that does not carry a kind. */
export function refuseKinds(
  { moduleId, definition }: DefinitionNodeRegistration,
  execute: NodeExecute,
): NodeExecute {
  const ports = Object.entries(definition.inputs ?? {})
    .filter(([, input]) => input.kind === "data" && (input.type === "geometry" || input.type === "scene"))
    .map(([port]) => port);
  const checks = KINDS.filter(({ carriers }) => !carriers.has(moduleId)).flatMap((kind) =>
    ports.filter((port) => !kind.carriers.has(`${moduleId}.${port}`)).map((port) => ({ ...kind, port })),
  );
  if (checks.length === 0) return execute;
  return (context) => {
    const inputs = context.inputs as Readonly<Record<string, unknown>>;
    for (const { port, heldBy, name, advice } of checks)
      if (holds(inputs[port], heldBy))
        throw new Error(`${moduleId} cannot work on ${name} (input "${port}"). ${advice}`);
    return execute(context);
  };
}
