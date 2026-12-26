import type { NodeExecutionContext } from "@cascade/contracts";
import { emptyGeometry, type Geometry } from "@cascade/contracts";

import { clipGeometry, type ClipKeep } from "../../geometry/clip.js";
import { bendGeometry, taperGeometry, twistGeometry, type DeformRegion, type TaperOptions } from "../../geometry/deform.js";
import { matchGroupPattern } from "../../geometry/groupPattern.js";
import { mirrorGeometry } from "../../geometry/mirror.js";
import { mountainGeometry, type MountainOptions } from "../../geometry/mountain.js";
import { polyExtrude, type PolyExtrudeOptions } from "../../geometry/polyExtrude.js";
import { rayGeometry, type RayOptions } from "../../geometry/ray.js";
import { reduceGeometry } from "../../geometry/reduce.js";
import { remeshGeometry } from "../../geometry/remesh.js";
import { revolveGeometry, type RevolveOptions } from "../../geometry/revolve.js";
import { scatterGeometry } from "../../geometry/scatter.js";
import { subdivideGeometry, type SubdivideOptions } from "../../geometry/subdivide.js";
import { sweepGeometry, type SweepOptions } from "../../geometry/sweep.js";
import type { bendDefinition, clipDefinition, mirrorDefinition, mountainDefinition, polyExtrudeDefinition, rayDefinition, reduceDefinition, remeshDefinition, revolveDefinition, scatterDefinition, subdivideDefinition, sweepDefinition, taperDefinition, twistDefinition } from "./shapingDefinitions.js";

/** The shaping nodes' bodies, loaded when one first cooks. */

export function executePolyExtrude({ inputs, props, outputs }: NodeExecutionContext<typeof polyExtrudeDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(polyExtrude(geometry, {
    ...props,
    group: props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "primitive", props.group),
    divideInto: props.divideInto as PolyExtrudeOptions["divideInto"],
    outputBack: props.outputBack as PolyExtrudeOptions["outputBack"],
    distance: inputs.distance,
    inset: inputs.inset,
    divisions: inputs.divisions,
  }));
}

export function executeRevolve({ inputs, props, outputs }: NodeExecutionContext<typeof revolveDefinition>): void {
  const { origin, direction, divisions, angles } = inputs;
  outputs.geometry.set(revolveGeometry(inputs.geometry ?? emptyGeometry(3), {
    ...props,
    type: props.type as RevolveOptions["type"],
    origin: Array.from(origin),
    direction: Array.from(direction),
    divisions,
    angles: [angles[0]!, angles[1]!],
  }));
}

export function executeMirror({ inputs, props, outputs }: NodeExecutionContext<typeof mirrorDefinition>): void {
  const { origin, direction, distance } = inputs;
  outputs.geometry.set(mirrorGeometry(inputs.geometry ?? emptyGeometry(3), {
    ...props,
    origin: Array.from(origin),
    direction: Array.from(direction),
    distance,
  }));
}

export function executeClip({ inputs, props, outputs }: NodeExecutionContext<typeof clipDefinition>): void {
  const { origin, direction, distance } = inputs;
  outputs.geometry.set(clipGeometry(inputs.geometry ?? emptyGeometry(3), {
    ...props,
    keep: props.keep as ClipKeep,
    origin: Array.from(origin),
    direction: Array.from(direction),
    distance,
  }));
}

export function executeSweep({ inputs, props, outputs }: NodeExecutionContext<typeof sweepDefinition>): void {
  const { geometry, section, up, radius, columns, scale, roll, twist } = inputs;
  outputs.geometry.set(sweepGeometry(geometry ?? emptyGeometry(3), section ?? undefined, {
    ...props,
    shape: props.shape as SweepOptions["shape"],
    up: Array.from(up),
    radius,
    columns,
    scale,
    roll,
    twist,
  }));
}

export function executeSubdivide({ inputs, props, outputs }: NodeExecutionContext<typeof subdivideDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(subdivideGeometry(geometry, {
    algorithm: props.algorithm as SubdivideOptions["algorithm"],
    depth: inputs.depth,
    creaseWeight: inputs.creaseWeight,
    creasePoints: props.creaseGroup.trim() === "" ? undefined : matchGroupPattern(geometry, "point", props.creaseGroup),
  }));
}

export function executeScatter({ inputs, props, outputs }: NodeExecutionContext<typeof scatterDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(scatterGeometry(geometry, {
    ...(props.by === "count" ? { count: inputs.count } : { density: inputs.density }),
    densityAttribute: props.densityAttribute,
    seed: inputs.seed,
    even: props.even,
    group: props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "primitive", props.group),
  }));
}

export function executeMountain({ inputs, props, outputs }: NodeExecutionContext<typeof mountainDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  const { amplitude, elementSize, offset, direction } = inputs;
  outputs.geometry.set(mountainGeometry(geometry, {
    ...props,
    along: props.along as MountainOptions["along"],
    group: props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "point", props.group),
    amplitude,
    elementSize,
    offset,
    direction: Array.from(direction),
  }));
}

type Deforms = Pick<NodeExecutionContext<typeof bendDefinition>, "props"> & {
  readonly inputs: Pick<NodeExecutionContext<typeof bendDefinition>["inputs"], "origin" | "direction" | "length">;
};

function regionOf(geometry: Geometry, { inputs, props }: Deforms): DeformRegion {
  return {
    fit: props.region === "fit",
    origin: Array.from(inputs.origin),
    direction: Array.from(inputs.direction),
    length: inputs.length,
    limit: props.limit,
    both: props.both,
    group: props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "point", props.group),
  };
}

export function executeBend({ inputs, props, outputs }: NodeExecutionContext<typeof bendDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(bendGeometry(geometry, { ...regionOf(geometry, { inputs, props }), up: Array.from(inputs.up), angle: inputs.angle }));
}

export function executeTwist({ inputs, props, outputs }: NodeExecutionContext<typeof twistDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(twistGeometry(geometry, { ...regionOf(geometry, { inputs, props }), angle: inputs.angle }));
}

export function executeTaper({ inputs, props, outputs }: NodeExecutionContext<typeof taperDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(taperGeometry(geometry, {
    ...regionOf(geometry, { inputs, props }),
    up: Array.from(inputs.up),
    scale: inputs.scale,
    smooth: props.shape === "smooth",
    across: props.across as TaperOptions["across"],
  }));
}

export function executeRay({ inputs, props, outputs }: NodeExecutionContext<typeof rayDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  const surface = inputs.surface ?? emptyGeometry(3);
  outputs.geometry.set(rayGeometry(geometry, surface, {
    method: props.method as RayOptions["method"],
    direction: props.directionFrom === "vector" ? Array.from(inputs.direction) : undefined,
    facing: props.facing as RayOptions["facing"],
    farthest: props.farthest,
    maxDistance: props.limitDistance ? inputs.maxDistance : undefined,
    move: props.transform,
    scale: inputs.scale,
    lift: inputs.lift,
    normals: props.surfaceNormal,
    distanceAttribute: props.distanceAttribute,
    hitGroup: props.hitGroup,
    group: props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "point", props.group),
    surfaceGroup: props.surfaceGroup.trim() === "" ? undefined : matchGroupPattern(surface, "primitive", props.surfaceGroup),
  }));
}

const facesIn = (geometry: Geometry, group: string): Uint8Array | undefined => (group.trim() === "" ? undefined : matchGroupPattern(geometry, "primitive", group));

export function executeReduce({ inputs, props, outputs }: NodeExecutionContext<typeof reduceDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(reduceGeometry(geometry, {
    count: props.target === "count" ? inputs.count : undefined,
    percent: inputs.percent,
    holdBoundary: props.holdBoundary,
    seams: props.holdSeams,
    group: facesIn(geometry, props.group),
  }));
}

export function executeRemesh({ inputs, props, outputs }: NodeExecutionContext<typeof remeshDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(remeshGeometry(geometry, {
    length: inputs.length,
    creaseAngle: inputs.creaseAngle,
    iterations: props.iterations,
    seams: props.holdSeams,
    group: facesIn(geometry, props.group),
  }));
}
