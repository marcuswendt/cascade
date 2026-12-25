import type { AttributeLevel, NodeExecutionContext } from "@cascade/contracts";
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
import { promoteAttribute, type AttributeReduction } from "../../geometry/promote.js";
import { resampleGeometry } from "../../geometry/resample.js";
import type {
  attributeDefinition,
  attributePromoteDefinition,
  attributeTransferDefinition,
  cleanDefinition,
  connectivityDefinition,
  deleteDefinition,
  fillHolesDefinition,
  fuseDefinition,
  groupDefinition,
  measureDefinition,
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
