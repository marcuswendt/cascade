/**
 * Slide nodes sideways until the wires read cleanly.
 *
 * The layered layout orders rows by counting crossings between straight,
 * row-to-row links. What Studio draws is one curve per wire, from the real dot
 * to the real dot, past every row between, so a tidy order can still put a wire
 * behind a box. This pass scores the curves themselves (`score.ts`) and tries,
 * for each node, the places likely to help: straight under what feeds it, on a
 * column others keep, either end of a gap in its row, or swapped with a
 * neighbour. A move is kept only when the cost falls.
 *
 * Rows never change. Deterministic: bounded by a count of comparisons, not by time.
 */

import { boxesOverlap, columnOf, COST, curveHits, curvesCross, offColumns, wireCurve, type Polyline, type ScoreBox, type ScoreWire } from "./score.js";

export interface RefineOptions {
  /** Boxes that must stay where they are. */
  readonly fixed: ReadonlySet<string>;
  /** Furthest left and right a box may reach; a frame's members stay in the frame. */
  readonly bounds: (id: string) => readonly [number, number];
  /** Frames this box is not a member of. */
  readonly blocked?: (box: ScoreBox) => boolean;
  /** How much searching to do, in comparisons of a wire or box with another. */
  readonly work: number;
}

const ROW_CLEARANCE = 36;
const SEARCH_STEPS = 24;
const PASSES = 6;
/** Breaks ties toward straight wires without ever outweighing a counted fault. */
const SLANT = 1 / 20_000;

/** Moves `boxes` in place. Returns the work done. */
export function refineLevel(boxes: readonly ScoreBox[], wires: readonly ScoreWire[], options: RefineOptions): number {
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const links = wires.filter((wire) => byId.has(wire.from) && byId.has(wire.to));
  const touching = new Map<string, number[]>(boxes.map((box) => [box.id, []]));
  links.forEach((wire, index) => {
    touching.get(wire.from)!.push(index);
    if (wire.to !== wire.from) touching.get(wire.to)!.push(index);
  });
  const curve = (index: number) => wireCurve(links[index]!, byId.get(links[index]!.from)!, byId.get(links[index]!.to)!, SEARCH_STEPS);
  const curves: Polyline[] = links.map((_, index) => curve(index));

  let work = 0;
  const hits = (index: number, box: ScoreBox): number => {
    const wire = links[index]!, line = curves[index]!;
    let cost = 0;
    if (box.id !== wire.from && box.id !== wire.to && curveHits(line, box.body, box)) cost += COST.behindBox;
    if (box.label && curveHits(line, box.label, box)) cost += COST.behindBox;
    if (box.caption && box.id !== wire.from && curveHits(line, box.caption, box)) cost += COST.captionHits;
    return cost;
  };
  /** Everything the cost counts that depends on where `moved` are. */
  const costAround = (moved: readonly ScoreBox[]): number => {
    const mine = new Set(moved.flatMap((box) => touching.get(box.id)!));
    work += (mine.size + moved.length) * (links.length + boxes.length);
    // Rows never change here, so only columns can.
    let cost = COST.misaligned * offColumns(boxes);
    for (const index of mine) {
      const line = curves[index]!;
      cost += Math.abs(line[0]![0] - line[line.length - 1]![0]) * SLANT;
      for (let other = 0; other < links.length; other += 1) {
        if (other === index || (mine.has(other) && other < index)) continue;
        if (curvesCross(line, curves[other]!)) cost += COST.crossings;
      }
      for (const box of boxes) cost += hits(index, box);
    }
    for (const box of moved) {
      for (let other = 0; other < links.length; other += 1) if (!mine.has(other)) cost += hits(other, box);
      for (const other of boxes) if (other !== box && boxesOverlap(box, other)) cost += COST.overlaps;
    }
    return cost;
  };
  const place = (moved: readonly ScoreBox[], xs: readonly number[]) => {
    moved.forEach((box, index) => { box.x = xs[index]!; });
    for (const index of new Set(moved.flatMap((box) => touching.get(box.id)!))) curves[index] = curve(index);
  };
  const allowed = (box: ScoreBox): boolean => {
    const [left, right] = options.bounds(box.id);
    return box.x >= left && box.x + box.width <= right && !options.blocked?.(box)
      && !boxes.some((other) => other !== box && boxesOverlap(box, other, ROW_CLEARANCE));
  };

  const movable = boxes.filter((box) => !box.note && !options.fixed.has(box.id));
  const attempt = (moved: readonly ScoreBox[], options_: readonly (readonly number[])[]): boolean => {
    if (work >= options.work) return false;
    const start = moved.map((box) => box.x);
    let best = costAround(moved);
    let chosen: readonly number[] = start;
    for (const xs of options_) {
      if (work >= options.work) break;
      if (xs.every((x, index) => x === start[index])) continue;
      place(moved, xs);
      work += moved.length * boxes.length;
      if (!moved.every(allowed)) continue;
      const cost = costAround(moved);
      if (cost < best - 1e-9) {
        best = cost;
        chosen = xs;
      }
    }
    place(moved, chosen);
    return chosen !== start;
  };

  /** Where a box might go, as the x of its left edge. */
  const candidates = (box: ScoreBox): number[] => {
    const found = new Set<number>();
    const ends = touching.get(box.id)!.map((index) => {
      const wire = links[index]!;
      return wire.from === box.id
        ? byId.get(wire.to)!.x + wire.end[0] - wire.start[0]
        : byId.get(wire.from)!.x + wire.start[0] - wire.end[0];
    });
    for (const x of ends) found.add(Math.round(x));
    if (ends.length > 1) found.add(Math.round(ends.reduce((sum, x) => sum + x, 0) / ends.length));
    const inset = columnOf(box) - box.x;
    const columns = [...new Set(boxes.filter((other) => !other.note && other !== box).map(columnOf))]
      .sort((a, b) => Math.abs(a - columnOf(box)) - Math.abs(b - columnOf(box)) || a - b);
    for (const column of columns.slice(0, 10)) found.add(Math.round(column - inset));
    for (const other of boxes) {
      if (other === box || other.y >= box.y + box.height || box.y >= other.y + other.height) continue;
      found.add(Math.ceil(other.x + other.width + ROW_CLEARANCE));
      found.add(Math.floor(other.x - ROW_CLEARANCE - box.width));
    }
    return [...found];
  };

  for (let pass = 0; pass < PASSES && work < options.work; pass += 1) {
    let improved = false;
    for (const box of movable) if (attempt([box], candidates(box).map((x) => [x]))) improved = true;
    for (const [index, box] of movable.entries()) {
      for (const other of movable.slice(index + 1)) {
        if (other.y !== box.y) continue;
        // Swap columns, or swap the ends of the span when the two differ in width.
        const [left, right] = box.x < other.x ? [box, other] : [other, box];
        const end = right.x + right.width;
        const swaps = [[right.x, left.x], [end - left.width, left.x]] as const;
        if (attempt([left, right], swaps)) improved = true;
      }
    }
    if (!improved) break;
  }
  return work;
}
