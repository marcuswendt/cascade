import type { AttributeLevel, Geometry, NodeExecutionContext } from "@cascade/contracts";
import { emptyGeometry, POSITION_ATTRIBUTE } from "@cascade/contracts";

import { fillAttribute, noiseSource, type AttributeOperation, type ElementSource } from "../../geometry/attributeFill.js";
import { geometryError } from "../../geometry/attributes.js";
import { cleanGeometry } from "../../geometry/clean.js";
import { connectPrimitives, type ConnectivityBy } from "../../geometry/connectivity.js";
import { transferAttributes } from "../../geometry/attributeTransfer.js";
import { deleteElements } from "../../geometry/delete.js";
import { fillHoles } from "../../geometry/fillHoles.js";
import { fuseGeometry } from "../../geometry/fuse.js";
import { createGroup, type GroupMergeMode } from "../../geometry/groupCreate.js";
import { elementExpression } from "../../geometry/elementExpression.js";
import { guessGroupLevel, matchAttributeNames, matchGroupPattern } from "../../geometry/groupPattern.js";
import type { GroupLevel } from "../../geometry/groups.js";
import { measureGeometry } from "../../geometry/measure.js";
import { mergePieces, splitPieces, type PieceKind } from "../../geometry/pieces.js";
import { promoteAttribute, type AttributeReduction } from "../../geometry/promote.js";
import { resampleGeometry } from "../../geometry/resample.js";
import { setMaterial } from "../../geometry/setMaterial.js";
import type {
  attributeDefinition,
  attributePromoteDefinition,
  attributeTransferDefinition,
  cleanDefinition,
  connectivityDefinition,
  deleteDefinition,
  fillHolesDefinition,
  forEachDefinition,
  fuseDefinition,
  groupDefinition,
  loopDefinition,
  loopEndDefinition,
  loopPieceDefinition,
  materialDefinition,
  measureDefinition,
  pieceDefinition,
  resampleDefinition,
} from "./controlDefinitions.js";

/** The control nodes' bodies, loaded when one first cooks. */

export function executeGroup({ inputs, props, outputs }: NodeExecutionContext<typeof groupDefinition>): void {
  const { size, center, direction, spreadAngle } = inputs;
  outputs.geometry.set(createGroup(inputs.geometry ?? emptyGeometry(3), {
    name: props.groupName,
    level: props.groupType as GroupLevel,
    base: props.baseGroup,
    bounds: props.bounding ? { size, center, partial: props.includePartial } : undefined,
    normal: props.normals ? { direction, spreadAngle, opposite: props.opposite } : undefined,
    merge: props.initialMerge as GroupMergeMode,
  }));
}

export function executeDelete({ inputs, props, outputs }: NodeExecutionContext<typeof deleteDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  if (props.group.trim() === "") return outputs.geometry.set(geometry);
  const level = props.groupType === "guess" ? guessGroupLevel(geometry, props.group) : (props.groupType as GroupLevel);
  const selected = matchGroupPattern(geometry, level, props.group);
  const mask = props.deleteNonSelected ? selected.map((member) => 1 - member) : selected;
  outputs.geometry.set(deleteElements(geometry, level, mask, props));
}

const VECTOR_SIZES: Record<string, number> = { vector2: 2, vector: 3, vector4: 4 };

export function executeAttribute({ inputs, props, outputs }: NodeExecutionContext<typeof attributeDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  const { attributeName: name, attributeType, setBy } = props;
  const level = props.attributeClass as AttributeLevel;
  const { value } = inputs;
  const vector = Array.from(inputs.vector);
  const size = VECTOR_SIZES[attributeType] ?? 1;
  let source: ElementSource;
  if (setBy === "expression") source = elementExpression(geometry, level, props.expression, { value, vector });
  else if (setBy === "noise") {
    if (attributeType === "string") geometryError("attribute-type", "noise gives numbers; choose a number type or set the text by value or expression");
    source = noiseSource(geometry, level, size, { ...props, elementSize: inputs.elementSize, offset: inputs.offset, amplitude: inputs.amplitude });
  } else {
    const constant = attributeType === "string" ? props.text : size === 1 ? value : vector.slice(0, size);
    source = () => constant;
  }
  outputs.geometry.set(fillAttribute(geometry, {
    level,
    name,
    type: attributeType === "string" || attributeType === "integer" ? attributeType : "float",
    size,
    group: props.group,
    operation: props.operation as AttributeOperation,
  }, source));
}

export function executeMaterial({ inputs, props, outputs }: NodeExecutionContext<typeof materialDefinition>): void {
  outputs.geometry.set(setMaterial(inputs.geometry ?? emptyGeometry(3), {
    group: props.group,
    color: props.setColor ? inputs.baseColor : undefined,
    rough: inputs.roughness,
    metallic: inputs.metallic,
    glow: inputs.emission,
  }));
}

export function executeAttributePromote({ inputs, props, outputs }: NodeExecutionContext<typeof attributePromoteDefinition>): void {
  let geometry = inputs.geometry ?? emptyGeometry(3);
  const from = props.originalClass as AttributeLevel;
  const names = matchAttributeNames(geometry, from, props.attributes);
  const newName = props.newName.trim();
  if (newName && names.length > 1)
    geometryError("promote-name", `${names.join(", ")} cannot all become ${newName}; clear New Name or promote one at a time`);
  for (const name of names)
    geometry = promoteAttribute(geometry, {
      name,
      from,
      to: props.newClass as AttributeLevel,
      reduction: props.method as AttributeReduction,
      as: newName || undefined,
      keepSource: !props.deleteOriginal || (from === "point" && name === POSITION_ATTRIBUTE),
    });
  outputs.geometry.set(geometry);
}

export function executeAttributeTransfer({ inputs, props, outputs }: NodeExecutionContext<typeof attributeTransferDefinition>): void {
  outputs.geometry.set(transferAttributes(inputs.geometry ?? emptyGeometry(3), inputs.source ?? emptyGeometry(3), {
    level: props.attributeClass as GroupLevel,
    attributes: props.attributes,
    group: props.group,
    sourceGroup: props.sourceGroup,
    distance: props.limitDistance ? inputs.distance : undefined,
    blendWidth: inputs.blendWidth,
    samples: props.samples,
  }));
}

export function executeResample({ inputs, props, outputs }: NodeExecutionContext<typeof resampleDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  outputs.geometry.set(resampleGeometry(geometry, {
    ...(props.method === "segments" ? { segments: inputs.segments } : { spacing: inputs.length }),
    byEdge: props.byEdge,
    group: props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "primitive", props.group),
    curveU: props.curveU.trim() || undefined,
  }));
}

export function executeFuse({ inputs, props, outputs }: NodeExecutionContext<typeof fuseDefinition>): void {
  const geometry = inputs.geometry ?? emptyGeometry(3);
  const candidates = props.group.trim() === "" ? undefined : matchGroupPattern(geometry, "point", props.group);
  outputs.geometry.set(fuseGeometry(geometry, { distance: props.distance, candidates }));
}

export function executeClean({ inputs, props, outputs }: NodeExecutionContext<typeof cleanDefinition>): void {
  outputs.geometry.set(cleanGeometry(inputs.geometry ?? emptyGeometry(3), {
    unusedPoints: props.unusedPoints,
    degenerate: props.degenerate,
  }));
}

export function executeFillHoles({ inputs, props, outputs }: NodeExecutionContext<typeof fillHolesDefinition>): void {
  outputs.geometry.set(fillHoles(inputs.geometry ?? emptyGeometry(3), { maxSides: props.maxSides }));
}

export function executeConnectivity({ inputs, props, outputs }: NodeExecutionContext<typeof connectivityDefinition>): void {
  outputs.geometry.set(connectPrimitives(inputs.geometry ?? emptyGeometry(3), {
    name: props.attributeName,
    by: props.by as ConnectivityBy,
  }));
}

export function executeMeasure({ inputs, props, outputs }: NodeExecutionContext<typeof measureDefinition>): void {
  outputs.geometry.set(measureGeometry(inputs.geometry ?? emptyGeometry(3), {
    area: props.area,
    perimeter: props.perimeter,
    volume: props.volume,
  }));
}

/** Splits, runs `each` per piece, and merges the kept results in piece order. Shared by a box and a block's Loop End. */
async function runPieces(
  nodeId: string,
  geometry: Geometry,
  settings: { pieces: string; attributeName: string; by: string },
  each: NonNullable<NodeExecutionContext<typeof forEachDefinition>["each"]>,
  signal: NodeExecutionContext<typeof forEachDefinition>["signal"],
  into: string,
): Promise<Geometry | undefined> {
  const pieces = splitPieces(geometry, { kind: settings.pieces as PieceKind, attribute: settings.attributeName, by: settings.by as ConnectivityBy });
  const results = await each(pieces);
  // A cancelled run resolves with fewer results: merging them would pass for a whole one.
  if (signal.aborted) return undefined;
  const kept: Geometry[] = [];
  results.forEach((result, piece) => {
    if (result === null) return;
    if ((result as Partial<Geometry> | undefined)?.kind !== "geometry")
      geometryError("foreach-result", `${nodeId} piece ${piece} gave ${Array.isArray(result) ? "an array" : `a value of type ${typeof result}`}, not geometry. Wire geometry into ${into}`);
    const { pointCount, primitiveCount } = result as Geometry;
    if (pointCount || primitiveCount) kept.push(result as Geometry);
  });
  return mergePieces(kept, geometry);
}

export async function executeForEach({ nodeId, inputs, props, outputs, each, signal }: NodeExecutionContext<typeof forEachDefinition>): Promise<void> {
  if (!each) geometryError("foreach-unsupported", "this host cannot run a For Each box: it gives the node no way to run its contents");
  const merged = await runPieces(nodeId, inputs.geometry ?? emptyGeometry(3), props, each, signal, "the box's Output");
  if (merged) outputs.geometry.set(merged);
}

/** A block's Loop: passes its geometry on to the block. */
export function executeLoop({ inputs, outputs }: NodeExecutionContext<typeof loopDefinition>): void {
  outputs.loop.set(inputs.geometry ?? emptyGeometry(3));
}

/** A block's Loop Piece, outside a block: piece 0 of 1. Inside one, the runtime sets the outputs. */
export function executeLoopPiece({ inputs, outputs }: NodeExecutionContext<typeof loopPieceDefinition>): void {
  outputs.geometry.set(inputs.loop ?? emptyGeometry(3));
  outputs.index.set(0);
  outputs.count.set(1);
}

/**
 * A block's Loop End in Pieces mode. The runtime gives `loop` the Loop's
 * geometry (its input) and `each` the pass over pieces. In Feedback mode the
 * runtime sets the output itself, so this does nothing.
 */
export async function executeLoopEnd({ nodeId, inputs, props, outputs, each, signal }: NodeExecutionContext<typeof loopEndDefinition>): Promise<void> {
  if (props.mode === "feedback") return;
  if (!each) geometryError("foreach-unsupported", "this host cannot run a block: it gives the node no way to run its body");
  const merged = await runPieces(nodeId, inputs.loop ?? emptyGeometry(3), props, each, signal, "its geometry input");
  if (merged) outputs.geometry.set(merged);
}

/** Runs only outside a For Each box: inside one, the runtime sets the outputs. */
export function executePiece({ inputs, outputs }: NodeExecutionContext<typeof pieceDefinition>): void {
  outputs.geometry.set(inputs.geometry ?? emptyGeometry(3));
  outputs.index.set(0);
  outputs.count.set(1);
}
