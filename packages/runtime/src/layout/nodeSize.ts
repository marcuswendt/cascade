/**
 * How big Studio will draw a node, and where its parts are, without a DOM.
 *
 * Studio's Clean Up measures each node; a headless layout has to estimate the
 * same footprint or it packs columns too tight and names run into the next
 * node. The numbers follow `packages/canvas/src/NodeUI.svelte` and were checked
 * against the Studio DOM:
 *
 * - the box is at least 80px wide inside a 1px border and grows with its widest
 *   port row: each port 12px with 4px between, centred, a variadic list one
 *   80px pill;
 * - the box is 38px tall with a 12px port row above and below; the names of what
 *   is wired into a variadic list are stacked above it;
 * - the name sits beside the box, 12px semibold, cut off at 180px;
 * - a caption wraps under the node at the node's width, 11px italic; one set to
 *   the right starts beside the last output dot and wraps at 180px.
 *
 * Character widths are averages for the UI font. Names round up: a gap slightly
 * too big is fine, a name under its neighbour is not. Of 48 captions measured in
 * Studio, 37 match to the line and 3 come out short, by the average used here.
 */

import type { Rect, ScoreBox } from "./score.js";

/** One port as drawn: a dot, or the pill of a variadic list. */
export type DrawnPort = "dot" | "pill";

export interface NodeSizeInput {
  /** The node id, which is the name Studio prints beside the box. */
  readonly name: string;
  readonly inputs: readonly DrawnPort[];
  readonly outputs: readonly DrawnPort[];
  /** Wires into variadic lists; each adds a line above the box. */
  readonly listed?: number;
  readonly comment?: string;
  /** Where Studio draws the comment; under the node unless `right`, beside the output dots. */
  readonly captionSide?: "right";
}

export interface NodeGeometry extends Omit<ScoreBox, "id" | "x" | "y"> {
  /** Each port's centre, relative to the node's position. */
  readonly inputs: readonly (readonly [number, number])[];
  readonly outputs: readonly (readonly [number, number])[];
}

const PORT = 12;
const PORT_GAP = 4;
const PILL = 80;
const BOX_MIN = 80;
const BOX_HEIGHT = 38;
const LABEL_GAP = 10;
const LABEL_MAX = 180;
const LABEL_HALF = 9;
const NAME_CHAR = 7;
const COMMENT_CHAR = 5.6;
const COMMENT_LINE = 13;
const COMMENT_TOP = 4;
const COMMENT_MAX = 180;
const LISTED_LINE = 19;

const portWidth = (port: DrawnPort) => (port === "pill" ? PILL : PORT);
const rowWidth = (ports: readonly DrawnPort[]) => ports.reduce((sum, port) => sum + portWidth(port), 0) + Math.max(0, ports.length - 1) * PORT_GAP;

export function estimateNodeSize(input: NodeSizeInput): NodeGeometry {
  const box = Math.max(BOX_MIN, rowWidth(input.inputs) - 2, rowWidth(input.outputs) - 2);
  const named = box + LABEL_GAP + Math.min(LABEL_MAX, Math.ceil(input.name.length * NAME_CHAR) + 5);
  const list = input.listed ? input.listed * LISTED_LINE + 3 : 0;
  const top = PORT + list;
  const drawn = top + BOX_HEIGHT + PORT;
  const comment = input.comment?.trim();
  const caption = comment ? captionRect(comment, input, box, named, drawn) : null;
  const dots = (ports: readonly DrawnPort[], y: number) => {
    let x = 1 + box / 2 - rowWidth(ports) / 2;
    return ports.map((port) => {
      const centre = [x + portWidth(port) / 2, y] as const;
      x += portWidth(port) + PORT_GAP;
      return centre;
    });
  };
  return {
    width: Math.max(named, caption?.[2] ?? 0),
    height: Math.max(drawn, caption?.[3] ?? 0),
    body: [0, top, box, top + BOX_HEIGHT],
    label: [box + LABEL_GAP, drawn / 2 - LABEL_HALF, named, drawn / 2 + LABEL_HALF],
    ...(caption ? { caption } : {}),
    inputs: dots(input.inputs, PORT / 2),
    outputs: dots(input.outputs, drawn - PORT / 2),
  };
}

/** Under the node; or beside its last output dot, level with the dots, so a wire going down misses it. */
function captionRect(comment: string, input: NodeSizeInput, box: number, named: number, drawn: number): Rect {
  if (input.captionSide !== "right" || !input.outputs.length) {
    const top = drawn + COMMENT_TOP;
    return [0, top, named, top + wrappedLines(comment, named) * COMMENT_LINE];
  }
  const left = 1 + box / 2 + rowWidth(input.outputs) / 2 + PORT_GAP;
  const lines = wrappedLines(comment, COMMENT_MAX);
  const width = lines > 1 ? COMMENT_MAX : Math.min(COMMENT_MAX, Math.ceil(comment.length * COMMENT_CHAR));
  return [left, drawn - PORT, left + width, drawn - PORT + lines * COMMENT_LINE];
}

/** The footprint of a text or sticky; Studio lets one without a height grow with its words. */
export function estimateTextSize(text: string, size: { width?: number; height?: number }, style: { fontSize?: number; padding?: number }): { width: number; height: number } {
  const font = style.fontSize || 14;
  const pad = 2 * (style.padding ?? 0);
  const lines = text.split("\n");
  const width = size.width || Math.min(540, Math.ceil(Math.max(...lines.map((line) => line.length)) * font * 0.55) + pad);
  const wrapped = lines.reduce((sum, line) => sum + wrappedLines(line, width - pad, font * 0.55), 0);
  return { width, height: size.height || Math.ceil(wrapped * font * 1.4) + pad };
}

/** Lines a caption takes when wrapped at word boundaries to `width`. */
function wrappedLines(text: string, width: number, char = COMMENT_CHAR): number {
  const perLine = Math.max(1, Math.floor(width / char));
  let lines = 1;
  let used = 0;
  for (const { length } of text.split(/\s+/)) {
    if (used && used + 1 + length > perLine) {
      lines += 1;
      used = length;
    } else {
      used += (used ? 1 : 0) + length;
    }
    if (used > perLine) {
      lines += Math.floor((used - 1) / perLine);
      used = used % perLine || perLine;
    }
  }
  return lines;
}
