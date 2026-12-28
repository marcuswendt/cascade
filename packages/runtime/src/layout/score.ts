/**
 * How cleanly one canvas (the top level, or the inside of one subnet) reads.
 *
 * Counts what a person trips over: wires that cross, wires that run behind a
 * box or a name they do not connect, wires over a caption, boxes on top of each
 * other, wires that run up instead of down, and boxes a few pixels off a row or
 * column. Zero everywhere is a clean graph.
 *
 * Wires are the curve Studio draws: a cubic that leaves its dot straight down
 * and arrives straight down, each handle half the height between the ends.
 */

/** x0, y0, x1, y1. In a `ScoreBox`, relative to the box's position. */
export type Rect = readonly [number, number, number, number];
type Point = readonly [number, number];
export type Polyline = readonly Point[];

export interface ScoreBox {
  readonly id: string;
  x: number;
  y: number;
  /** The whole footprint: box, name and caption. */
  readonly width: number;
  readonly height: number;
  readonly body: Rect;
  readonly label?: Rect;
  readonly caption?: Rect;
  /** A note or picture: wires should miss it, but it sets no row or column. */
  readonly note?: boolean;
}

/** A Group annotation: only its members belong inside it. */
export interface ScoreFrame {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Every node, note and frame inside, at any depth. */
  readonly members: ReadonlySet<string>;
}

export interface ScoreWire {
  readonly from: string;
  readonly to: string;
  /** The dots, relative to the position of the node each sits on. */
  readonly start: Point;
  readonly end: Point;
}

export interface LayoutCounts {
  readonly wires: number;
  readonly crossings: number;
  /** Wires behind a box or name they do not connect. */
  readonly behindBox: number;
  /** Wires over another node's caption. */
  readonly captionHits: number;
  /** Wires over their own source's caption. A caption under the dot is always crossed, whatever the positions, so these cost nothing; `captionSide` "right" clears them. */
  readonly ownCaptionHits: number;
  /** Boxes on boxes, and boxes on a frame they are not a member of. */
  readonly overlaps: number;
  /** Wires whose end is not below their start. */
  readonly upward: number;
  /** Nodes just off (1 to 24px) a row or a column that others keep. */
  readonly misaligned: number;
}

export interface LayoutScore extends LayoutCounts {
  /** The counts weighted into one number, for comparing two layouts. 0 is clean. */
  readonly cost: number;
  /** What was counted, as `a->b x c->d`, `a->b over c caption`, `a on b`. */
  readonly details: {
    readonly crossings: string[];
    readonly behindBox: string[];
    readonly captionHits: string[];
    readonly overlaps: string[];
    readonly upward: string[];
    readonly misaligned: string[];
  };
}

export const COST = { overlaps: 12, upward: 8, crossings: 6, behindBox: 6, captionHits: 4, misaligned: 1 } as const;
const NEAR = 24;
const STEPS = 60;

function costOf(counts: Omit<LayoutCounts, "wires" | "ownCaptionHits">): number {
  return (Object.keys(COST) as (keyof typeof COST)[]).reduce((sum, key) => sum + COST[key] * counts[key], 0);
}

export function wireCurve(wire: ScoreWire, from: { x: number; y: number }, to: { x: number; y: number }, steps = STEPS): Polyline {
  const ax = from.x + wire.start[0], ay = from.y + wire.start[1];
  const bx = to.x + wire.end[0], by = to.y + wire.end[1];
  const handle = 0.5 * Math.abs(by - ay);
  const points: Point[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps, u = 1 - t;
    const p = u * u * u, q = 3 * u * u * t, r = 3 * u * t * t, s = t * t * t;
    points.push([(p + q) * ax + (r + s) * bx, p * ay + q * (ay + handle) + r * (by - handle) + s * by]);
  }
  return points;
}

/** Whether two wires cross. Wires that share a dot meet there, which is not a crossing. */
export function curvesCross(a: Polyline, b: Polyline): boolean {
  if (!boundsMeet(a, b)) return false;
  const first = samePoint(a[0]!, b[0]!) ? 1 : 0;
  const last = samePoint(a[a.length - 1]!, b[b.length - 1]!) ? 1 : 0;
  // A wire that runs down only ever runs down, so the segments level with this one are found by walking both once.
  const sorted = runsDown(b);
  const [x0, y0, x1, y1] = boundsOf(b);
  let from = first;
  for (let i = first; i < a.length - 1 - last; i += 1) {
    const p = a[i]!, q = a[i + 1]!;
    const low = Math.min(p[1], q[1]), high = Math.max(p[1], q[1]);
    if (high < y0 - 0.5 || low > y1 + 0.5 || Math.max(p[0], q[0]) < x0 - 0.5 || Math.min(p[0], q[0]) > x1 + 0.5) continue;
    if (sorted && runsDown(a)) while (from < b.length - 1 - last && b[from + 1]![1] < low) from += 1;
    for (let j = from; j < b.length - 1 - last; j += 1) {
      const r = b[j]!, s = b[j + 1]!;
      if (sorted && r[1] > high) break;
      if ((r[1] < low && s[1] < low) || (r[1] > high && s[1] > high)) continue;
      // On the line counts as one side, so wires that meet exactly at a sample still cross.
      if (side(r, s, p) > 0 !== side(r, s, q) > 0 && side(p, q, r) > 0 !== side(p, q, s) > 0) return true;
    }
  }
  return false;
}

/** Whether a wire enters a rectangle placed at `at`. */
export function curveHits(curve: Polyline, rect: Rect, at: { x: number; y: number }): boolean {
  const x0 = at.x + rect[0], y0 = at.y + rect[1], x1 = at.x + rect[2], y1 = at.y + rect[3];
  const [left, top, right, bottom] = boundsOf(curve);
  if (right <= x0 || left >= x1 || bottom <= y0 || top >= y1) return false;
  for (let i = 0; i < curve.length - 1; i += 1) {
    const p = curve[i]!, q = curve[i + 1]!;
    if (Math.max(p[1], q[1]) <= y0 || Math.min(p[1], q[1]) >= y1) continue;
    for (let k = 0; k <= 4; k += 1) {
      const x = p[0] + ((q[0] - p[0]) * k) / 4, y = p[1] + ((q[1] - p[1]) * k) / 4;
      if (x0 < x && x < x1 && y0 < y && y < y1) return true;
    }
  }
  return false;
}

type Area = Pick<ScoreBox, "x" | "y" | "width" | "height">;

export function boxesOverlap(a: Area, b: Area, gap = 0): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Where a node's column runs: the middle of its box, which is where a single wire leaves it. */
export const columnOf = (box: ScoreBox) => box.x + (box.body[0] + box.body[2]) / 2;

/** For each node near a line others keep, that line: the commonest value among neighbours at most 24px apart. */
export function nearestLines(boxes: readonly ScoreBox[], value: (box: ScoreBox) => number): Map<string, { at: number; line: number }> {
  const sorted = boxes.filter((box) => !box.note).map((box) => ({ id: box.id, at: Math.round(value(box)) })).sort((a, b) => a.at - b.at);
  const found = new Map<string, { at: number; line: number }>();
  for (let start = 0; start < sorted.length;) {
    let end = start + 1;
    while (end < sorted.length && sorted[end]!.at - sorted[end - 1]!.at <= NEAR) end += 1;
    const cluster = sorted.slice(start, end);
    const counts = new Map<number, number>();
    for (const { at } of cluster) counts.set(at, (counts.get(at) ?? 0) + 1);
    const line = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
    for (const { id, at } of cluster) found.set(id, { at, line });
    start = end;
  }
  return found;
}

/** The nodes just off a row or a column, as `id row` or `id column`. */
function misalignedBoxes(boxes: readonly ScoreBox[]): string[] {
  const off = (axis: string, value: (box: ScoreBox) => number) =>
    [...nearestLines(boxes, value)].filter(([, { at, line }]) => at !== line).map(([id]) => `${id} ${axis}`);
  return [...off("row", (box) => box.y), ...off("column", columnOf)];
}

/** How many nodes `misalignedBoxes` would call off a column. Counts only, because the search asks thousands of times. */
export function offColumns(boxes: readonly ScoreBox[]): number {
  const at: number[] = [];
  for (const box of boxes) if (!box.note) at.push(Math.round(columnOf(box)));
  at.sort((a, b) => a - b);
  let off = 0, cluster = 0, run = 0, most = 0;
  for (let i = 0; i < at.length; i += 1) {
    const step = i ? at[i]! - at[i - 1]! : Infinity;
    if (step > NEAR) { off += cluster - most; cluster = 0; most = 0; }
    run = step === 0 ? run + 1 : 1;
    cluster += 1;
    most = Math.max(most, run);
  }
  return off + cluster - most;
}

export function scoreLevel(boxes: readonly ScoreBox[], wires: readonly ScoreWire[], frames: readonly ScoreFrame[] = []): LayoutScore {
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const drawn = wires.flatMap((wire) => {
    const from = byId.get(wire.from), to = byId.get(wire.to);
    return from && to ? [{ ...wire, name: `${wire.from}->${wire.to}`, curve: wireCurve(wire, from, to) }] : [];
  });
  const details = { crossings: [] as string[], behindBox: [] as string[], captionHits: [] as string[], overlaps: [] as string[], upward: [] as string[], misaligned: misalignedBoxes(boxes) };
  let ownCaptionHits = 0;

  drawn.forEach((wire, index) => {
    if (wire.curve[wire.curve.length - 1]![1] <= wire.curve[0]![1]) details.upward.push(wire.name);
    for (let next = index + 1; next < drawn.length; next += 1) {
      const other = drawn[next]!;
      if (curvesCross(wire.curve, other.curve)) details.crossings.push(`${wire.name} x ${other.name}`);
    }
    for (const box of boxes) {
      const connects = box.id === wire.from || box.id === wire.to;
      if (!connects && curveHits(wire.curve, box.body, box)) details.behindBox.push(`${wire.name} over ${box.id} ${box.note ? "note" : "body"}`);
      if (box.label && curveHits(wire.curve, box.label, box)) details.behindBox.push(`${wire.name} over ${box.id} label`);
      if (box.caption && curveHits(wire.curve, box.caption, box)) {
        if (box.id === wire.from) ownCaptionHits += 1;
        else details.captionHits.push(`${wire.name} over ${box.id} caption`);
      }
    }
  });
  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) if (boxesOverlap(box, other)) details.overlaps.push(`${box.id} on ${other.id}`);
    for (const frame of frames) if (!frame.members.has(box.id) && boxesOverlap(box, frame)) details.overlaps.push(`${box.id} on ${frame.id}`);
  });
  frames.forEach((frame, index) => {
    for (const other of frames.slice(index + 1)) {
      if (!frame.members.has(other.id) && !other.members.has(frame.id) && boxesOverlap(frame, other)) details.overlaps.push(`${frame.id} on ${other.id}`);
    }
  });

  const counts = {
    crossings: details.crossings.length,
    behindBox: details.behindBox.length,
    captionHits: details.captionHits.length,
    overlaps: details.overlaps.length,
    upward: details.upward.length,
    misaligned: details.misaligned.length,
  };
  return { wires: drawn.length, ...counts, ownCaptionHits, cost: costOf(counts), details };
}

const side = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const samePoint = (a: Point, b: Point) => Math.abs(a[0] - b[0]) < 0.5 && Math.abs(a[1] - b[1]) < 0.5;

/** Not a level wire: rounding makes its points wobble. */
const runsDown = (curve: Polyline) => curve[0]![1] + 0.5 < curve[curve.length - 1]![1];

/**
 * A rectangle no point of a wire leaves. A curve stays within its two ends
 * sideways, and one that runs down does so in height too; one that runs up
 * overshoots each end by less than its handle, half its height. The 0.5 is for
 * the rounding of a level one.
 */
function boundsOf(curve: Polyline): Rect {
  const a = curve[0]!, b = curve[curve.length - 1]!;
  const over = runsDown(curve) ? 0 : Math.max(0, a[1] - b[1]) / 2 + 0.5;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]) - over, Math.max(a[0], b[0]), Math.max(a[1], b[1]) + over];
}

function boundsMeet(a: Polyline, b: Polyline): boolean {
  const [ax0, ay0, ax1, ay1] = boundsOf(a), [bx0, by0, bx1, by1] = boundsOf(b);
  return ax0 <= bx1 && bx0 <= ax1 && ay0 <= by1 && by0 <= ay1;
}
