/**
 * Score and re-lay a whole document, every subnet level on its own.
 *
 * Positions only (and a Group's `size`). Groups keep their members, and lines
 * and polylines move with their start point. Sizes are estimated
 * (`layout/nodeSize.ts`) because a document has none.
 *
 * Deliberately NOT run by ordinary edits: `node add` and `connect` place one
 * node among siblings that stay put (`layout.ts`).
 */

import { arrangeLevel, scoreArrangement, type ArrangeInput } from "../layout/arrange.js";
import type { LevelElement } from "../layout/levels.js";
import { estimateNodeSize, estimateTextSize, type DrawnPort, type NodeGeometry } from "../layout/nodeSize.js";
import { type LayoutCounts, type LayoutScore, type ScoreBox, type ScoreWire } from "../layout/score.js";
import { parentOf, positionOf, readWire, setPosition, type EditableDocument, type EditableNode, type Endpoint, type JsonObject, type NodePorts, type PortInfo, type Wire } from "./document.js";
import type { Point } from "./layout.js";

export type PortLookup = (node: EditableNode) => NodePorts | null;

/** The counts of every level added up, and each level's own. */
export interface DocumentLayoutScore extends LayoutCounts {
  readonly cost: number;
  /** `level` is a subnet id, or `null` for the top level. */
  readonly levels: readonly (LayoutScore & { readonly level: string | null })[];
  /** Levels too big to score, left out of every count. Only there when some are. */
  readonly unscored?: readonly (string | null)[];
}

/** Nodes, annotations and wires one level may have and still be scored: scoring compares them in pairs, and nobody reads a level this big. */
const SCORED_LEVEL_LIMIT = 4_000;

export interface LayoutDocumentOptions {
  /** Lay out this subnet and every level nested inside it; the whole graph otherwise. */
  readonly in?: string | null;
  /** Nodes and annotations that must stay exactly where they are. */
  readonly pinned?: readonly string[];
}

export interface LayoutDocumentResult {
  /** Ids of the nodes and annotations that moved. */
  readonly moved: string[];
  /** The levels looked at; `null` is the top level. */
  readonly levels: (string | null)[];
  readonly before: DocumentLayoutScore;
  readonly after: DocumentLayoutScore;
}

/** How cleanly a graph reads; `cost` 0 is clean. Changes nothing. */
export function scoreLayout(document: EditableDocument, portsOf: PortLookup, options: Pick<LayoutDocumentOptions, "in"> = {}): DocumentLayoutScore {
  const scored: DocumentLayoutScore["levels"][number][] = [];
  const unscored: (string | null)[] = [];
  for (const [level, input] of describeLevels(document, portsOf, options.in)) {
    if (input.elements.length + input.wires.length > SCORED_LEVEL_LIMIT) unscored.push(level);
    else scored.push({ level, ...scoreArrangement(input) });
  }
  return { ...total(scored), ...(unscored.length ? { unscored } : {}) };
}

/** A score without its levels: the cost and the counts, for a report. */
export function layoutCounts({ levels: _levels, ...counts }: DocumentLayoutScore): Omit<DocumentLayoutScore, "levels"> {
  return counts;
}

/** Re-lay a graph in place. A level moves only when the result scores strictly better than it does now. */
export function layoutDocument(document: EditableDocument, portsOf: PortLookup, options: LayoutDocumentOptions = {}): LayoutDocumentResult {
  const pinned = new Set(options.pinned ?? []);
  const elements = new Map<string, JsonObject>([...document.nodes, ...annotationsOf(document)].map((element) => [String(element.id), element]));
  const moved: string[] = [];
  const before: DocumentLayoutScore["levels"][number][] = [];
  const after: DocumentLayoutScore["levels"][number][] = [];
  for (const [level, input] of describeLevels(document, portsOf, options.in)) {
    const result = arrangeLevel({ ...input, pinned });
    before.push({ level, ...result.before });
    after.push({ level, ...result.after });
    for (const [id, size] of result.groupSizes) elements.get(id)!.size = { ...size };
    for (const [id, next] of result.positions) {
      const element = elements.get(id) as EditableNode;
      const from = input.positions.get(id)!;
      const dx = next.x - from.x, dy = next.y - from.y;
      if (!dx && !dy) continue;
      setPosition(element, next);
      if (element.endPosition !== undefined) element.endPosition = shift(element.endPosition, dx, dy);
      if (Array.isArray(element.points)) element.points = element.points.map((point) => shift(point, dx, dy));
      moved.push(id);
    }
  }
  return { moved, levels: before.map(({ level }) => level), before: total(before), after: total(after) };
}

function describeLevels(document: EditableDocument, portsOf: PortLookup, within?: string | null): Map<string | null, ArrangeInput> {
  type Level = { elements: LevelElement[]; positions: Map<string, Point>; boxes: ScoreBox[]; wires: ScoreWire[] };
  const levels = new Map<string | null, Level>();
  const wanted = within ? subnetsWithin(document, within) : null;
  const levelOf = (parent: string | null): Level | null => {
    if (wanted && !(parent && wanted.has(parent))) return null;
    const level = levels.get(parent) ?? { elements: [], positions: new Map(), boxes: [], wires: [] };
    levels.set(parent, level);
    return level;
  };
  const wires = (document.connections ?? []).map(readWire).filter((wire): wire is Wire => wire !== null);
  const ends = new Map<string, { into: Endpoint[]; outOf: Endpoint[] }>(document.nodes.map((node) => [node.id, { into: [], outOf: [] }]));
  for (const { from, to } of wires) {
    ends.get(to.node)?.into.push(to);
    ends.get(from.node)?.outOf.push(from);
  }
  const drawn = new Map<string, { parent: string | null; ports: NodePorts; geometry: NodeGeometry }>();

  for (const node of document.nodes) {
    const parent = parentOf(node);
    const level = levelOf(parent);
    if (!level) continue;
    const { into, outOf } = ends.get(node.id)!;
    const ports = portsOf(node) ?? { inputs: wiredPorts(into), outputs: wiredPorts(outOf) };
    const geometry = estimateNodeSize({
      name: node.id,
      inputs: ports.inputs.map(drawnAs),
      outputs: ports.outputs.map(drawnAs),
      listed: into.filter((end) => ports.inputs[portAt(ports.inputs, end)]?.variadic).length,
      ...(typeof node.comment === "string" ? { comment: node.comment } : {}),
      ...(node.captionSide === "right" ? { captionSide: "right" } : {}),
    });
    const { width, height, body, label, caption } = geometry;
    const position = positionOf(node);
    drawn.set(node.id, { parent, ports, geometry });
    level.positions.set(node.id, position);
    level.elements.push({ id: node.id, parent, width, height });
    level.boxes.push({ id: node.id, ...position, width, height, body, ...(label ? { label } : {}), ...(caption ? { caption } : {}) });
  }
  for (const annotation of annotationsOf(document)) {
    const parent = parentOf(annotation);
    const level = levelOf(parent);
    if (!level) continue;
    const frame = annotation.type === "Group";
    const saved = annotation.size as { width?: unknown; height?: unknown } | undefined;
    const size = { width: Number(saved?.width) || 0, height: Number(saved?.height) || 0 };
    const { width, height } = annotation.type === "Text"
      ? estimateTextSize(String(annotation.content ?? ""), size, (annotation.style ?? {}) as { fontSize?: number; padding?: number })
      : { width: size.width || (frame ? 300 : 240), height: size.height || (frame ? 200 : 104) };
    const position = positionOf(annotation);
    level.positions.set(annotation.id, position);
    level.elements.push({ id: annotation.id, parent, width, height, annotation: true, ...(frame ? { members: membersOf(annotation) } : {}) });
    // A line or an arrow has no area a wire could hide behind.
    if (frame || annotation.endPosition !== undefined || annotation.points !== undefined) continue;
    level.boxes.push({ id: annotation.id, ...position, width, height, body: [0, 0, width, height], note: true });
  }
  for (const level of levels.values()) level.elements = withMembersInside(level.elements, level.positions);
  for (const wire of wires) {
    const from = drawn.get(wire.from.node), to = drawn.get(wire.to.node);
    if (!from || !to || from.parent !== to.parent) continue;
    const start = from.geometry.outputs[portAt(from.ports.outputs, wire.from)];
    const end = to.geometry.inputs[portAt(to.ports.inputs, wire.to)];
    if (start && end) levels.get(from.parent)!.wires.push({ from: wire.from.node, to: wire.to.node, start, end });
  }
  return new Map([...levels].sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")));
}

const drawnAs = (port: PortInfo): DrawnPort => (port.variadic ? "pill" : "dot");

/** Which declared port a wire ends on. Studio saves the second wire into a list `image` as `image_1`. */
function portAt(ports: readonly PortInfo[], end: Endpoint): number {
  const named = ports.findIndex((port) => port.name === end.port);
  if (named >= 0) return named;
  const list = ports.findIndex((port) => port.variadic && port.name.replace(/_\d+$/, "") === end.port.replace(/_\d+$/, ""));
  return list >= 0 ? list : Math.min(end.index, ports.length - 1);
}

/** For a node with no known definition: as many ports as its wires use. */
function wiredPorts(ends: readonly Endpoint[]): PortInfo[] {
  const found: PortInfo[] = [];
  for (const end of ends) found[end.index] = { name: end.port, index: end.index, kind: "data", type: "any", variadic: false };
  return Array.from(found, (port, index) => port ?? { name: "", index, kind: "data", type: "any", variadic: false });
}

/**
 * Frames with the members a reader sees: what the file lists, and anything
 * else drawn wholly inside, in the smallest frame around it.
 */
function withMembersInside(elements: readonly LevelElement[], positions: ReadonlyMap<string, Point>): LevelElement[] {
  const here = new Set(elements.map((element) => element.id));
  const frames = elements.filter((element) => element.members);
  const members = new Map(frames.map((frame) => [frame.id, frame.members!.filter((id) => here.has(id))]));
  const listed = new Set([...members.values()].flat());
  const area = (element: LevelElement) => element.width * element.height;
  const bySize = [...frames].sort((a, b) => area(a) - area(b) || a.id.localeCompare(b.id));
  for (const element of elements) {
    if (listed.has(element.id)) continue;
    const at = positions.get(element.id)!;
    const around = bySize.find((frame) => {
      const corner = positions.get(frame.id)!;
      return frame.id !== element.id && area(frame) > area(element) && at.x >= corner.x && at.y >= corner.y
        && at.x + element.width <= corner.x + frame.width && at.y + element.height <= corner.y + frame.height;
    });
    if (around) members.get(around.id)!.push(element.id);
  }
  return elements.map((element) => element.members ? { ...element, members: members.get(element.id)! } : element);
}

function subnetsWithin(document: EditableDocument, root: string): Set<string> {
  const found = new Set([root]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const node of document.nodes) if (found.has(parentOf(node) ?? "")) found.add(node.id);
  }
  return found;
}

const annotationsOf = (document: EditableDocument) =>
  (Array.isArray(document.annotations) ? document.annotations : []).filter((annotation): annotation is EditableNode => typeof annotation.id === "string");

const membersOf = (annotation: JsonObject) =>
  (Array.isArray(annotation.containedElements) ? annotation.containedElements : []).filter((id): id is string => typeof id === "string");

function total(levels: DocumentLayoutScore["levels"]): DocumentLayoutScore {
  const sum = (key: keyof LayoutCounts | "cost") => levels.reduce((all, level) => all + level[key], 0);
  return {
    cost: sum("cost"), wires: sum("wires"), crossings: sum("crossings"), behindBox: sum("behindBox"), captionHits: sum("captionHits"),
    ownCaptionHits: sum("ownCaptionHits"), overlaps: sum("overlaps"), upward: sum("upward"), misaligned: sum("misaligned"), levels,
  };
}

function shift(point: unknown, dx: number, dy: number): unknown {
  if (Array.isArray(point)) return [Number(point[0]) + dx, Number(point[1]) + dy];
  if (point && typeof point === "object") {
    const { x, y } = point as { x?: unknown; y?: unknown };
    return { ...point, x: Number(x) + dx, y: Number(y) + dy };
  }
  return point;
}
