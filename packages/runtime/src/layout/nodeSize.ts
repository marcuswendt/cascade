/**
 * How big Studio will draw a node, without a DOM.
 *
 * Studio's Clean Up measures each node's `offsetWidth`; a headless layout has
 * to estimate the same footprint or it packs columns too tight and the names
 * run into the next node. The numbers follow `packages/canvas/src/NodeUI.svelte`:
 *
 * - the box is at least 80px wide and grows with its widest port row, each
 *   port 12px with 4px between, and a variadic list drawn as one 80px pill;
 * - the name sits beside the box after an 8px gap, 12px semibold, cut off at
 *   180px;
 * - a comment wraps under the node at the node's width, 11px italic;
 * - the box is 36px tall with a 12px port row above and below.
 *
 * Character widths are averages for the UI font, rounded up so an estimate
 * errs wide: a gap slightly too big is fine, a name under its neighbour is not.
 */

export interface NodeSizeInput {
  /** The node id, which is the name Studio prints beside the box. */
  readonly name: string;
  readonly inputs: number;
  readonly outputs: number;
  /** Inputs drawn as one variadic pill instead of a dot each. */
  readonly variadicInputs?: boolean;
  readonly comment?: string;
}

const PORT = 12;
const PORT_GAP = 4;
const PILL = 80;
const BOX_MIN = 80;
const LABEL_GAP = 8;
const LABEL_MAX = 180;
const NAME_CHAR = 7.4;
const COMMENT_CHAR = 6.2;
const COMMENT_LINE = 15;
const COMMENT_TOP = 4;
const HEIGHT = PORT + 36 + PORT;

const portRow = (count: number) => (count > 0 ? count * PORT + (count - 1) * PORT_GAP : 0);

export function estimateNodeSize(input: NodeSizeInput): { width: number; height: number } {
  const inputRow = input.variadicInputs ? Math.max(PILL, portRow(input.inputs)) : portRow(input.inputs);
  const box = Math.max(BOX_MIN, inputRow, portRow(input.outputs));
  const label = Math.min(LABEL_MAX, Math.ceil(input.name.length * NAME_CHAR));
  const width = box + LABEL_GAP + label;
  const comment = input.comment?.trim();
  const height = comment ? HEIGHT + COMMENT_TOP + wrappedLines(comment, width) * COMMENT_LINE : HEIGHT;
  return { width, height };
}

/** Lines a comment takes when wrapped at word boundaries to `width`. */
function wrappedLines(text: string, width: number): number {
  const perLine = Math.max(1, Math.floor(width / COMMENT_CHAR));
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/)) {
    const length = word.length;
    if (used && used + 1 + length > perLine) {
      lines += 1;
      used = length;
    } else {
      used += (used ? 1 : 0) + length;
    }
    if (used > perLine) {
      lines += Math.floor((used - 1) / perLine);
      used = used % perLine;
    }
  }
  return lines;
}
