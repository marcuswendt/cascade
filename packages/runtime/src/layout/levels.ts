/**
 * Lay out every level of a graph: the top level and the inside of each subnet,
 * each on its own, because a nested element's position is relative to its
 * subnet and a wire never crosses a subnet boundary.
 *
 * This is the whole of "Clean Up Layout", minus measuring. Studio passes the
 * sizes it measured from the DOM; `cascade graph layout` passes the estimate
 * from `nodeSize.ts`. Both then get the same positions from the same code.
 */

import { layoutTopDownGrouped, type GroupedLayoutOptions } from "./grouped.js";
import type { LayoutEdge } from "./topDown.js";

type Point = { x: number; y: number };
type Size = { width: number; height: number };

export interface LevelElement {
  readonly id: string;
  /** The subnet the element sits in; `null` for the top level. */
  readonly parent: string | null;
  readonly width: number;
  readonly height: number;
  /** An annotation (note, image, line, group) rather than a computing node. */
  readonly annotation?: boolean;
  /** Present on a Group annotation: the elements it frames. */
  readonly members?: readonly string[];
}

export interface LevelLayout {
  /** New position for every element laid out, relative to its parent. */
  readonly positions: Map<string, Point>;
  /** New frame size for every Group laid out. */
  readonly groupSizes: Map<string, Size>;
}

/**
 * Positions for each level in `levels` (default: every level present).
 * Deterministic: the result depends only on the ids, sizes and edges, never on
 * array order.
 */
export function layoutLevels(
  elements: readonly LevelElement[],
  edges: readonly LayoutEdge[],
  options: GroupedLayoutOptions & { levels?: ReadonlySet<string | null> } = {},
): LevelLayout {
  const positions = new Map<string, Point>();
  const groupSizes = new Map<string, Size>();
  const parents = [...new Set(elements.map((element) => element.parent))]
    .filter((parent) => !options.levels || options.levels.has(parent))
    .sort((a, b) => (a ?? "").localeCompare(b ?? ""));

  for (const parent of parents) {
    const level = elements.filter((element) => element.parent === parent).sort((a, b) => a.id.localeCompare(b.id));
    const ids = new Set(level.map((element) => element.id));
    const groups = level
      .filter((element) => element.members)
      .map((element) => ({ id: element.id, members: [...element.members!] }));
    const owned = new Set(groups.flatMap((group) => group.members));
    const items = level
      .filter((element) => !element.members)
      .map((element) => ({
        id: element.id,
        width: element.width,
        height: element.height,
        // A loose note is not part of the flow; it goes in the margin.
        decorative: element.annotation === true && !owned.has(element.id),
      }));
    const local = edges
      .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
      .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    const result = layoutTopDownGrouped(items, local, groups, undefined, options);
    for (const [id, point] of result.positions) if (ids.has(id)) positions.set(id, point);
    for (const [id, size] of result.groupSizes) if (ids.has(id)) groupSizes.set(id, size);
  }
  return { positions, groupSizes };
}
