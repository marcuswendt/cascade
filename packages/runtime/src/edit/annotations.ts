/**
 * Editing what a graph looks like: text, sticky notes, the frames behind
 * groups of nodes, and a node's own colour. None of it changes a cook.
 *
 * The three kinds are Studio's annotations. `text` is a `Text`, `sticky` a
 * `Text` with a background, `frame` a `Group` (its nodes are
 * `containedElements`, so dragging the frame in Studio drags them). One
 * `color` means what the eye expects of each: the ink of a text, the paper of
 * a sticky, the border, fill and title of a frame.
 */

import {
  parentOf,
  positionOf,
  readWire,
  setOrderedKey,
  setPosition,
  wireLabel,
  NODE_KEY_ORDER,
  type EditableDocument,
  type EditableNode,
  type JsonObject,
} from "./document.js";
import { GraphEditError, type GraphEditor } from "./graphEditor.js";
import type { Point } from "./layout.js";

const ANNOTATION_KINDS = ["text", "sticky", "frame"] as const;
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

export type CaptionSide = "below" | "right";

/** What `annotation.add` and `annotation.set` share. */
export interface AnnotationFields {
  readonly text?: string;
  /** `#rgb`, `#rrggbb` or either with alpha; `null` goes back to the default. */
  readonly color?: string | null;
  /** Pixels; text and sticky only. */
  readonly fontSize?: number;
  /** Canvas pixels. A text or sticky without a height grows with its text. */
  readonly size?: { readonly width: number; readonly height?: number };
  readonly position?: Point;
  /** Frame only: the nodes it holds. It is sized to fit them unless `size` or `position` says otherwise. */
  readonly around?: readonly string[];
}

export interface AddAnnotationInput extends AnnotationFields {
  readonly kind: AnnotationKind;
  readonly id?: string;
  /** Subnet to draw it in. A frame around nodes is drawn where they are. */
  readonly in?: string;
}

export interface AnnotationSummary {
  readonly id: string;
  /** `text`, `sticky` or `frame`; another annotation Studio drew keeps its own type (`Line`, `Image`). */
  readonly kind: string;
  readonly parent: string | null;
  readonly position: Point;
  readonly size?: Readonly<Record<string, unknown>>;
  readonly text?: string;
  readonly color?: string;
  readonly around?: readonly string[];
}

/** The order `Graph.toJSON` writes an annotation in. */
const ANNOTATION_KEY_ORDER = [
  "id", "type", "position", "content", "src", "size", "points", "endPosition",
  "from", "to", "label", "mark", "style", "caption", "containedElements", "parent",
];
const DOCUMENT_KEY_ORDER = ["version", "metadata", "annotations", "nodes", "connections", "editor"];

const STICKY_PAPER = "#f4d35e";
const DARK_INK = "#1c1c1e";
const LIGHT_INK = "#ffffff";
const MAX_SIZE = 20000;
/** Room between a frame and its nodes; the top also holds the title. */
const FRAME_PADDING = { side: 24, top: 48, bottom: 24 };

export function addAnnotation(editor: GraphEditor, input: AddAnnotationInput): { annotation: AnnotationSummary } {
  const { document } = editor;
  const { kind } = input;
  if (!ANNOTATION_KINDS.includes(kind)) {
    throw new GraphEditError(`Unknown annotation kind ${JSON.stringify(kind)}; expected ${ANNOTATION_KINDS.join(", ")}`);
  }
  if (kind !== "frame" && !input.text) throw new GraphEditError(`A ${kind} needs its text`);
  if (kind === "frame" && !input.around?.length && !(input.position && input.size)) {
    throw new GraphEditError("A frame needs the nodes to go around, or both a position and a size");
  }
  const id = input.id ?? editor.uniqueId(kind);
  editor.assertFreeId(id);
  if (input.in) editor.requireContainer(input.in);

  const annotation: JsonObject = { id, type: kind === "frame" ? "Group" : "Text", position: [0, 0] };
  if (kind === "frame") annotation.containedElements = [];
  if (kind === "sticky") annotation.style = { fontSize: 14, color: DARK_INK, backgroundColor: STICKY_PAPER, padding: 12, borderRadius: 6 };
  if (kind === "sticky") annotation.size = { width: 220 };
  if (input.in) annotation.parent = input.in;
  const { color, ...fields } = input;
  change(document, annotation, color === null || color === undefined ? fields : { ...fields, color });
  if (!input.position && !input.around?.length) setPosition(asNode(annotation), placeFor(document, annotation));

  if (!document.annotations) setOrderedKey(document, "annotations", [], DOCUMENT_KEY_ORDER);
  document.annotations!.push(annotation);
  return { annotation: summarizeAnnotation(annotation) };
}

export function setAnnotation(editor: GraphEditor, id: string, fields: AnnotationFields): { annotation: AnnotationSummary } {
  const annotation = requireAnnotation(editor, id);
  if (!Object.values(fields).some((value) => value !== undefined)) {
    throw new GraphEditError("Nothing to change: give text, color, fontSize, size, position or around");
  }
  if (!(ANNOTATION_KINDS as readonly string[]).includes(kindOf(annotation))) {
    throw new GraphEditError(`${id} is a ${annotation.type}; only text, stickies and frames can be edited here`);
  }
  change(editor.document, annotation, fields);
  return { annotation: summarizeAnnotation(annotation) };
}

/** Remove an annotation of any type, with any wire from it. The nodes in a frame stay. */
export function removeAnnotation(editor: GraphEditor, id: string): { removed: string[]; wires: string[] } {
  requireAnnotation(editor, id);
  const { document } = editor;
  const wires: string[] = [];
  const kept = (document.connections ?? []).filter((raw) => {
    const wire = readWire(raw);
    if (!wire || (wire.from.node !== id && wire.to.node !== id)) return true;
    wires.push(wireLabel(wire));
    return false;
  });
  if (wires.length) {
    document.connections = kept;
    if (!kept.length) delete document.connections;
  }
  document.annotations = document.annotations!.filter((annotation) => annotation.id !== id);
  for (const annotation of document.annotations) {
    if (membersOf(annotation).includes(id)) annotation.containedElements = membersOf(annotation).filter((member) => member !== id);
  }
  if (!document.annotations.length) delete document.annotations;
  return { removed: [id], wires };
}

/** Tint nodes, or with `null` take the tint off. */
export function setNodeColor(editor: GraphEditor, ids: readonly string[], color: string | null): { nodes: string[]; color: string | null } {
  if (!Array.isArray(ids) || !ids.length) throw new GraphEditError("Name at least one node to colour");
  const nodes = ids.map((id) => editor.requireNode(id));
  if (color !== null) assertColor(color);
  for (const node of nodes) {
    if (color === null) delete node.color;
    else setOrderedKey(node, "color", color, NODE_KEY_ORDER);
  }
  return { nodes: [...ids], color };
}

/** Draw the captions of nodes under them (`below`, the default, which stores nothing) or `right` of their output dots. */
export function setCaptionSide(editor: GraphEditor, ids: readonly string[], side: CaptionSide): { nodes: string[]; side: CaptionSide } {
  if (!Array.isArray(ids) || !ids.length) throw new GraphEditError("Name at least one node");
  if (side !== "below" && side !== "right") throw new GraphEditError(`A caption goes below or right (got ${JSON.stringify(side)})`);
  for (const node of ids.map((id) => editor.requireNode(id))) {
    if (side === "below") delete node.captionSide;
    else setOrderedKey(node, "captionSide", side, NODE_KEY_ORDER);
  }
  return { nodes: [...ids], side };
}

export function summarizeAnnotation(annotation: JsonObject): AnnotationSummary {
  const kind = kindOf(annotation);
  const color = styleOf(annotation)[kind === "sticky" ? "backgroundColor" : "color"];
  const members = membersOf(annotation);
  return {
    id: String(annotation.id),
    kind,
    parent: parentOf(asNode(annotation)),
    position: positionOf(asNode(annotation)),
    ...(annotation.size && typeof annotation.size === "object" ? { size: annotation.size as JsonObject } : {}),
    ...(typeof annotation.content === "string" ? { text: annotation.content } : {}),
    ...(typeof color === "string" ? { color } : {}),
    ...(members.length ? { around: members } : {}),
  };
}

// ---------------------------------------------------------------------------

/** Check every field first, then write: a refused change leaves the annotation as it was. */
function change(document: EditableDocument, annotation: JsonObject, fields: AnnotationFields): void {
  const kind = kindOf(annotation);
  const { text, color, fontSize, size, position, around } = fields;
  if (text !== undefined && typeof text !== "string") throw new GraphEditError("text must be a string");
  if (color !== undefined && color !== null) assertColor(color);
  if (fontSize !== undefined) {
    if (kind === "frame") throw new GraphEditError("A frame's title has one size; fontSize is for text and stickies");
    assertBetween("fontSize", fontSize, 4, 400);
  }
  if (size !== undefined) {
    assertBetween("size width", size?.width, 1, MAX_SIZE);
    if (size.height !== undefined || kind === "frame") assertBetween("size height", size.height, 1, MAX_SIZE);
  }
  if (position !== undefined && !(Number.isFinite(position?.x) && Number.isFinite(position?.y))) {
    throw new GraphEditError("position needs a finite x and y");
  }
  const frame = around === undefined ? undefined : frameAround(document, annotation, around);

  const put = (key: string, value: unknown) => setOrderedKey(annotation, key, value, ANNOTATION_KEY_ORDER);
  if (frame) {
    put("containedElements", [...around!]);
    if (frame.parent) put("parent", frame.parent);
    else delete annotation.parent;
    if (!position) setPosition(asNode(annotation), frame.position);
    if (!size) put("size", frame.size);
  }
  if (text !== undefined) put("content", text);
  if (size) put("size", size.height === undefined ? { width: size.width } : { width: size.width, height: size.height });
  if (position) setPosition(asNode(annotation), position);

  const style: JsonObject = { ...styleOf(annotation) };
  if (fontSize !== undefined) style.fontSize = fontSize;
  if (color !== undefined && kind === "sticky") {
    style.backgroundColor = color ?? STICKY_PAPER;
    // Ink someone chose stays; ink chosen here follows the paper.
    if (style.color === undefined || style.color === DARK_INK || style.color === LIGHT_INK) style.color = inkOn(String(style.backgroundColor));
  } else if (color === null) delete style.color;
  else if (color !== undefined) style.color = color;
  if (Object.keys(style).length) put("style", style);
  else delete annotation.style;
}

/** The box around `members`, and the canvas they share. */
function frameAround(document: EditableDocument, annotation: JsonObject, members: readonly string[]) {
  if (kindOf(annotation) !== "frame") throw new GraphEditError("Only a frame goes around nodes");
  if (!Array.isArray(members) || !members.length) throw new GraphEditError("A frame needs at least one node to go around");
  if (new Set(members).size !== members.length) throw new GraphEditError("A frame names each node once");
  const annotations = document.annotations ?? [];
  const elements = members.map((id) => {
    const element = document.nodes.find((node) => node.id === id) ?? annotations.find((candidate) => candidate.id === id);
    if (!element) throw new GraphEditError(`No node "${id}" to go around`);
    if (id === annotation.id || holds(annotations, id, String(annotation.id))) throw new GraphEditError(`A frame cannot go around itself (${id})`);
    const owner = annotations.find((other) => other !== annotation && kindOf(other) === "frame" && membersOf(other).includes(id));
    if (owner) throw new GraphEditError(`${id} is already in frame ${owner.id}; a node is in one frame at a time`);
    return asNode(element);
  });
  const parent = parentOf(elements[0]!);
  if (elements.some((element) => parentOf(element) !== parent)) throw new GraphEditError("A frame's nodes must be on the same canvas (the same subnet)");
  if (annotation.parent && annotation.parent !== parent && !annotations.includes(annotation)) {
    throw new GraphEditError(`${members[0]} is not in ${annotation.parent}; a frame is drawn where its nodes are`);
  }
  const boxes = elements.map(boxOf);
  const left = Math.min(...boxes.map((box) => box.x)) - FRAME_PADDING.side;
  const top = Math.min(...boxes.map((box) => box.y)) - FRAME_PADDING.top;
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + FRAME_PADDING.side;
  const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + FRAME_PADDING.bottom;
  return { parent, position: { x: left, y: top }, size: { width: right - left, height: bottom - top } };
}

/** Whether frame `outer` holds `sought`, directly or through frames inside it. */
function holds(annotations: readonly JsonObject[], outer: string, sought: string, seen = new Set<string>()): boolean {
  if (seen.has(outer)) return false;
  seen.add(outer);
  const frame = annotations.find((candidate) => candidate.id === outer);
  return !!frame && membersOf(frame).some((member) => member === sought || holds(annotations, member, sought, seen));
}

/** Above everything on its canvas, at the left edge: beside the graph, never on it. */
function placeFor(document: EditableDocument, annotation: JsonObject): Point {
  const parent = parentOf(asNode(annotation));
  const boxes = [...document.nodes, ...(document.annotations ?? []).map(asNode)].filter((element) => parentOf(element) === parent).map(boxOf);
  if (!boxes.length) return { x: 40, y: 40 };
  return {
    x: Math.min(...boxes.map((box) => box.x)),
    y: Math.min(...boxes.map((box) => box.y)) - boxOf(asNode(annotation)).height - 40,
  };
}

/** Where an element is drawn. The document has no node sizes: a body is 80 by 36 between two port rows, 62 in all, with its name to the right. */
function boxOf(element: EditableNode): { x: number; y: number; width: number; height: number } {
  const { x, y } = positionOf(element);
  const size = element.size as { width?: unknown; height?: unknown } | undefined;
  if (element.type === "Text" || element.type === "Group" || size) {
    return { x, y, width: Number(size?.width) || (element.type === "Group" ? 300 : 540), height: Number(size?.height) || (element.type === "Group" ? 200 : 80) };
  }
  return { x, y, width: 96 + Math.ceil(element.id.length * 7.5), height: 62 };
}

function kindOf(annotation: JsonObject): string {
  const type = String(annotation.type ?? "").toLowerCase();
  if (type === "group") return "frame";
  if (type === "text") return styleOf(annotation).backgroundColor ? "sticky" : "text";
  return String(annotation.type);
}

function requireAnnotation(editor: GraphEditor, id: string): JsonObject {
  const annotations = editor.document.annotations ?? [];
  const found = annotations.find((annotation) => annotation.id === id);
  if (found) return found;
  if (editor.findNode(id)) throw new GraphEditError(`${id} is a node, not an annotation`);
  const known = annotations.map((annotation) => annotation.id).join(", ");
  throw new GraphEditError(`No annotation "${id}"${known ? `; this graph has ${known}` : "; this graph has none"}`);
}

function assertColor(color: unknown): void {
  if (typeof color === "string" && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return;
  throw new GraphEditError(`${JSON.stringify(color)} is not a colour: use hex, such as #7a5cff`);
}

function assertBetween(name: string, value: unknown, min: number, max: number): void {
  if (typeof value === "number" && value >= min && value <= max) return;
  throw new GraphEditError(`${name} must be a number from ${min} to ${max} (got ${JSON.stringify(value)})`);
}

/** Black or white, whichever reads better on `paper` (relative luminance, WCAG). */
function inkOn(paper: string): string {
  const hex = paper.length < 6 ? [...paper.slice(1)].map((digit) => digit + digit).join("") : paper.slice(1);
  const [r, g, b] = [0, 2, 4].map((at) => (parseInt(hex.slice(at, at + 2), 16) / 255) ** 2.2);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.18 ? DARK_INK : LIGHT_INK;
}

function styleOf(annotation: JsonObject): JsonObject {
  return annotation.style && typeof annotation.style === "object" ? (annotation.style as JsonObject) : {};
}

function membersOf(annotation: JsonObject): string[] {
  return Array.isArray(annotation.containedElements) ? annotation.containedElements.map(String) : [];
}

/** An annotation has a node's id, position and parent, which is all the shared helpers read. */
function asNode(annotation: JsonObject): EditableNode {
  return annotation as EditableNode;
}
