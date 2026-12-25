/**
 * `cascade graph layout`: re-lay a whole document top to bottom, every subnet
 * level, the way Studio's Clean Up Layout does (same `layoutLevels`).
 *
 * Positions only (and a Group's `size`). Groups keep their members, loose
 * notes go in a margin, lines and polylines move with their start point.
 * Sizes are estimated (`layout/nodeSize.ts`) instead of measured.
 *
 * Deliberately NOT run by ordinary edits: `node add` and `connect` place one
 * node among siblings that stay put (`layout.ts`).
 */

import { estimateNodeSize } from "../layout/nodeSize.js";
import { layoutLevels, type LevelElement } from "../layout/levels.js";
import { parentOf, positionOf, readWire, setPosition, type EditableDocument, type EditableNode, type JsonObject, type NodePorts, type Wire } from "./document.js";

export interface LayoutDocumentResult {
  /** How many nodes and annotations were laid out (moved or already in place). */
  readonly elements: number;
  readonly moved: string[];
  readonly levels: string[];
}

const NOTE = { width: 240, height: 104 };

export function layoutDocument(
  document: EditableDocument,
  portsOf: (node: EditableNode) => NodePorts | null,
  options: { in?: string | null } = {},
): LayoutDocumentResult {
  const nodes = document.nodes;
  const annotations = (Array.isArray(document.annotations) ? document.annotations : []) as JsonObject[];
  const wires = (document.connections ?? []).map(readWire).filter((wire): wire is Wire => wire !== null);
  const edges = wires.map((wire) => ({ from: wire.from.node, to: wire.to.node }));
  const wiredPorts = (id: string) => ({
    inputs: Math.max(0, ...wires.filter((wire) => wire.to.node === id).map((wire) => wire.to.index + 1)),
    outputs: Math.max(0, ...wires.filter((wire) => wire.from.node === id).map((wire) => wire.from.index + 1)),
  });

  const elements: LevelElement[] = [];
  for (const node of nodes) {
    const ports = portsOf(node);
    const counts = ports
      ? { inputs: ports.inputs.filter((port) => !port.variadic).length, outputs: ports.outputs.length, variadicInputs: ports.inputs.some((port) => port.variadic) }
      : wiredPorts(node.id);
    const size = estimateNodeSize({ name: node.id, ...counts, ...(typeof node.comment === "string" ? { comment: node.comment } : {}) });
    elements.push({ id: node.id, parent: parentOf(node), ...size });
  }
  for (const annotation of annotations) {
    if (typeof annotation.id !== "string") continue;
    const size = annotation.size as { width?: unknown; height?: unknown } | undefined;
    const group = annotation.type === "Group";
    const members = group && Array.isArray(annotation.containedElements)
      ? (annotation.containedElements as unknown[]).filter((id): id is string => typeof id === "string")
      : [];
    elements.push({
      id: annotation.id,
      parent: typeof annotation.parent === "string" && annotation.parent ? annotation.parent : null,
      width: Number(size?.width) || NOTE.width,
      height: Number(size?.height) || NOTE.height,
      annotation: true,
      ...(group ? { members } : {}),
    });
  }

  // `in` lays out that subnet and every level nested inside it.
  let levels: Set<string | null> | undefined;
  if (options.in) {
    levels = new Set([options.in]);
    for (let grew = true; grew;) {
      grew = false;
      for (const node of nodes) {
        const parent = parentOf(node);
        if (parent && levels.has(parent) && !levels.has(node.id)) {
          levels.add(node.id);
          grew = true;
        }
      }
    }
  }

  const { positions, groupSizes } = layoutLevels(elements, edges, levels ? { levels } : {});
  const moved: string[] = [];
  for (const node of nodes) {
    const next = positions.get(node.id);
    if (!next) continue;
    const before = positionOf(node);
    if (before.x === next.x && before.y === next.y) continue;
    setPosition(node, next);
    moved.push(node.id);
  }
  for (const annotation of annotations) {
    const id = annotation.id as string;
    const size = groupSizes.get(id);
    if (size) {
      const current = annotation.size as { width?: unknown; height?: unknown } | undefined;
      if (current?.width !== size.width || current?.height !== size.height) annotation.size = { ...size };
    }
    const next = positions.get(id);
    if (!next) continue;
    const before = positionOf(annotation as EditableNode);
    const dx = next.x - before.x;
    const dy = next.y - before.y;
    if (!dx && !dy) continue;
    setPosition(annotation as EditableNode, next);
    if (annotation.endPosition !== undefined) annotation.endPosition = shift(annotation.endPosition, dx, dy);
    if (Array.isArray(annotation.points)) annotation.points = annotation.points.map((point) => shift(point, dx, dy));
    moved.push(id);
  }

  const laid = [...new Set(elements.map((element) => element.parent))].filter((parent) => !levels || levels.has(parent));
  return { elements: positions.size, moved, levels: laid.map((parent) => parent ?? "root").sort() };
}

function shift(point: unknown, dx: number, dy: number): unknown {
  if (Array.isArray(point)) return [Number(point[0]) + dx, Number(point[1]) + dy];
  if (point && typeof point === "object") {
    const { x, y } = point as { x?: unknown; y?: unknown };
    return { ...point, x: Number(x) + dx, y: Number(y) + dy };
  }
  return point;
}
