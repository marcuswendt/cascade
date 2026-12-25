import type { NodeExecutionContext } from "@cascade/contracts";
import { emptyGeometry } from "@cascade/contracts";

import { deleteElements } from "../../geometry/delete.js";
import { createGroup, type GroupMergeMode } from "../../geometry/groupCreate.js";
import { guessGroupLevel, matchGroupPattern } from "../../geometry/groupPattern.js";
import type { GroupLevel } from "../../geometry/groups.js";
import type { deleteDefinition, groupDefinition } from "./controlDefinitions.js";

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
