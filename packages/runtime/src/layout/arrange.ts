/**
 * Choose where one level's nodes go: the cleanest of a few layouts, by `score.ts`.
 *
 * The candidates are the current positions with near-rows squared up, and a
 * fresh layered layout: from scratch, from the current left-to-right order and its
 * mirror, and with wide rows wrapped. Each is then refined sideways. What is there now wins every tie: a graph that
 * already reads cleanly does not move, and a second run moves something only when
 * that is cleaner still.
 *
 * Hand placement kept: a pinned element never moves, and three or more unlinked
 * nodes on one row stay on one row, unless two such rows contradict each other. A note just above or below a node, starting
 * at its left edge, is that node's label and moves with it.
 */

import { layoutLevels, type LevelElement } from "./levels.js";
import { refineLevel } from "./refine.js";
import { boxesOverlap, nearestLines, scoreLevel, type LayoutScore, type ScoreBox, type ScoreFrame, type ScoreWire } from "./score.js";

type Point = { x: number; y: number };
type Size = { width: number; height: number };

export interface ArrangeInput {
  /** Everything on the level, frames included, with current frame sizes. */
  readonly elements: readonly LevelElement[];
  /** Where each element is now. */
  readonly positions: ReadonlyMap<string, Point>;
  /** The nodes and notes a wire should miss. Not frames, not lines. */
  readonly boxes: readonly ScoreBox[];
  readonly wires: readonly ScoreWire[];
  /** Elements that must not move. Pinning a frame pins what is in it. */
  readonly pinned?: ReadonlySet<string>;
}

export interface Arrangement {
  readonly positions: ReadonlyMap<string, Point>;
  readonly groupSizes: ReadonlyMap<string, Size>;
  readonly before: LayoutScore;
  readonly after: LayoutScore;
}

interface Layout {
  readonly positions: Map<string, Point>;
  readonly groupSizes: Map<string, Size>;
}

const ROW_TOLERANCE = 4;
const ROW_MIN = 3;
/** Room a refined member keeps from its frame's sides. */
const FRAME_INSET = 24;
const ROUNDS = 4;
/** Comparisons one level may spend on refining, and the most one start may take. What the starts leave goes to the winner. */
const WORK = 20_000_000;
const START_WORK = WORK / 12;
/** How near a note sits to the node it labels: sideways between left edges, and the gap up or down. */
const LABEL_SIDE = 12;
const LABEL_GAP = 48;

/** Score a level as it stands. */
export function scoreArrangement({ elements, positions, boxes, wires }: ArrangeInput): LayoutScore {
  const frames = elements.filter((element) => element.members);
  return scoreLevel(boxes, wires, frames.map(({ id, width, height }) => ({ id, ...positions.get(id)!, width, height, members: membersWithin(id, frames) })));
}

export function arrangeLevel(input: ArrangeInput): Arrangement {
  const { elements, wires } = input;
  const frames = elements.filter((element) => element.members);
  const inside = new Map(frames.map((frame) => [frame.id, membersWithin(frame.id, frames)]));
  const owner = new Map(frames.flatMap((frame) => frame.members!.map((member) => [member, frame.id] as const)));
  const pinned = new Set(input.pinned ?? []);
  for (const id of [...pinned]) for (const member of inside.get(id) ?? []) pinned.add(member);

  const framesOf = (layout: Layout): ScoreFrame[] => frames.map((frame) => ({
    id: frame.id,
    ...layout.positions.get(frame.id)!,
    ...(layout.groupSizes.get(frame.id) ?? { width: frame.width, height: frame.height }),
    members: inside.get(frame.id)!,
  }));
  const labels = labelsOf(input.boxes, pinned);
  /** Put each label back where it was, relative to its node. */
  const withLabels = (layout: Layout): Layout => {
    for (const [note, { node, dx, dy }] of labels) {
      const at = layout.positions.get(node)!;
      layout.positions.set(note, { x: at.x + dx, y: at.y + dy });
    }
    return layout;
  };
  const boxesOf = (layout: Layout) => input.boxes.map((box) => ({ ...box, ...layout.positions.get(box.id)! }));
  const score = (layout: Layout) => scoreLevel(boxesOf(layout), wires, framesOf(layout));

  const rows = keptRows(input.boxes, wires, owner);
  const allowed = (layout: Layout): boolean =>
    rows.every((row) => row.every((id) => Math.abs(layout.positions.get(id)!.y - layout.positions.get(row[0]!)!.y) <= ROW_TOLERANCE))
    && framesOf(layout).every((frame) => {
      if (![...frame.members].some((id) => pinned.has(id))) return true;
      return boxesOf(layout).every((box) => !frame.members.has(box.id) || (
        box.x >= frame.x && box.y >= frame.y && box.x + box.width <= frame.x + frame.width && box.y + box.height <= frame.y + frame.height));
    });

  let left = WORK;
  const refined = (layout: Layout, work: number): Layout => {
    const boxes = boxesOf(layout);
    const placedFrames = framesOf(layout);
    const frameOf = new Map(placedFrames.map((frame) => [frame.id, frame]));
    left -= refineLevel(boxes, wires, {
      fixed: pinned,
      work,
      bounds: (id) => {
        const frame = frameOf.get(owner.get(id) ?? "");
        return frame ? [frame.x + FRAME_INSET, frame.x + frame.width - FRAME_INSET] : [-Infinity, Infinity];
      },
      blocked: (box) => placedFrames.some((frame) => !frame.members.has(box.id) && boxesOverlap(box, frame)),
    });
    const positions = new Map(layout.positions);
    for (const { id, x, y } of boxes) positions.set(id, { x, y });
    return withLabels({ positions, groupSizes: layout.groupSizes });
  };

  const squared = (layout: Layout): Layout => {
    const positions = new Map(layout.positions);
    for (const [id, { line }] of nearestLines(boxesOf(layout), (box) => box.y)) {
      if (!pinned.has(id)) positions.set(id, { x: positions.get(id)!.x, y: line });
    }
    return withLabels({ positions, groupSizes: layout.groupSizes });
  };

  const current: Layout = { positions: new Map(input.positions), groupSizes: new Map() };
  const width = new Map(elements.map((element) => [element.id, element.width]));
  const edges = wires.map(({ from, to, end }) => ({ from, to, port: Math.min(0.99, end[0] / (width.get(to)! + 1)) }));
  const order = new Map([...input.positions].map(([id, { x }]) => [id, x]));
  // Sorting settles near where it starts; the other end finds what it misses.
  const mirrored = new Map([...order].map(([id, x]) => [id, -x]));
  const fresh = (options: { maxRowWidth: number; order?: ReadonlyMap<string, number> }): Layout => {
    // A node and its labels are laid out as one block.
    const blocks = new Map(elements.map((element) => [element.id, { ...element, left: 0, top: 0 }]));
    for (const [note, { node, dx, dy }] of labels) {
      const block = blocks.get(node)!, label = blocks.get(note)!;
      const left = Math.min(block.left, dx), top = Math.min(block.top, dy);
      const right = Math.max(block.left + block.width, dx + label.width), bottom = Math.max(block.top + block.height, dy + label.height);
      blocks.set(node, { ...block, left, top, width: right - left, height: bottom - top });
      blocks.delete(note);
    }
    const { positions, groupSizes } = layoutLevels([...blocks.values()], edges, { rows, ...options });
    for (const [id, { left, top }] of blocks) {
      const at = positions.get(id)!;
      positions.set(id, { x: at.x - left, y: at.y - top });
    }
    const shift = offsetTo(input.positions, positions, pinned);
    for (const [id, { x, y }] of positions) positions.set(id, pinned.has(id) ? input.positions.get(id)! : { x: x + shift.x, y: y + shift.y });
    for (const id of pinned) groupSizes.delete(id);
    return withLabels({ positions, groupSizes });
  };

  const before = score(current);
  let best = { layout: current, score: before };
  /** Takes the layout when it is allowed and strictly cleaner. */
  const consider = (layout: Layout): boolean => {
    if (!allowed(layout)) return false;
    const next = score(layout);
    if (next.cost >= best.score.cost) return false;
    best = { layout, score: next };
    return true;
  };
  if (before.cost > 0) {
    const starts = [current, squared(current), fresh({ maxRowWidth: Infinity }), fresh({ maxRowWidth: Infinity, order }), fresh({ maxRowWidth: Infinity, order: mirrored }), fresh({ maxRowWidth: 1850 })];
    for (const start of starts) if (best.score.cost > 0) consider(refined(start, START_WORK));
    // Refining the winner again can still find a little; stop when it does not.
    for (let round = 0; round < ROUNDS && left > 0 && best.score.cost > 0; round += 1) if (!consider(refined(best.layout, left))) break;
  }
  return { positions: best.layout.positions, groupSizes: best.layout.groupSizes, before, after: best.score };
}

/** The notes that label a node, and where each sits relative to it. */
function labelsOf(boxes: readonly ScoreBox[], pinned: ReadonlySet<string>): Map<string, { node: string; dx: number; dy: number }> {
  const found = new Map<string, { node: string; dx: number; dy: number }>();
  for (const note of boxes) {
    if (!note.note || pinned.has(note.id)) continue;
    const near = boxes
      .filter((box) => !box.note && Math.abs(box.x - note.x) <= LABEL_SIDE)
      .map((box) => ({ box, gap: Math.max(box.y - (note.y + note.height), note.y - (box.y + box.height)) }))
      .filter(({ gap }) => gap >= 0 && gap <= LABEL_GAP)
      .sort((a, b) => a.gap - b.gap || a.box.id.localeCompare(b.box.id))[0];
    if (near) found.set(note.id, { node: near.box.id, dx: note.x - near.box.x, dy: note.y - near.box.y });
  }
  return found;
}

/** Three or more nodes level with each other in one frame (or none), with no path between any two. */
function keptRows(boxes: readonly ScoreBox[], wires: readonly ScoreWire[], owner: ReadonlyMap<string, string>): string[][] {
  const next = new Map<string, string[]>();
  for (const wire of wires) next.set(wire.from, [...(next.get(wire.from) ?? []), wire.to]);
  const below = new Map(boxes.map((box) => {
    const seen = new Set<string>();
    const queue = [...(next.get(box.id) ?? [])];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(next.get(id) ?? []));
    }
    return [box.id, seen] as const;
  }));
  const rows: { y: number; frame: string | undefined; ids: string[] }[] = [];
  for (const box of boxes.filter((entry) => !entry.note).sort((a, b) => a.y - b.y || a.id.localeCompare(b.id))) {
    const frame = owner.get(box.id);
    const row = rows.find((entry) => entry.frame === frame && box.y - entry.y <= ROW_TOLERANCE
      && entry.ids.every((id) => !below.get(id)!.has(box.id) && !below.get(box.id)!.has(id)));
    if (row) row.ids.push(box.id);
    else rows.push({ y: box.y, frame, ids: [box.id] });
  }
  // Longest first; a row that would put a node above its own input is let go.
  const kept: string[][] = [];
  for (const { ids } of rows.filter((row) => row.ids.length >= ROW_MIN).sort((a, b) => b.ids.length - a.ids.length)) {
    if (canHold([...kept, ids], boxes, wires)) kept.push(ids);
  }
  return kept;
}

/** Whether the graph still flows one way with each row treated as a single node. */
function canHold(rows: readonly (readonly string[])[], boxes: readonly ScoreBox[], wires: readonly ScoreWire[]): boolean {
  const unit = new Map(rows.flatMap((row) => row.map((id) => [id, row[0]!] as const)));
  const of = (id: string) => unit.get(id) ?? id;
  const waiting = new Map(boxes.map((box) => [of(box.id), 0]));
  for (const { to } of wires) waiting.set(of(to), waiting.get(of(to))! + 1);
  const ready = [...waiting].filter(([, count]) => count === 0).map(([id]) => id);
  let done = 0;
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    done += 1;
    for (const wire of wires) {
      if (of(wire.from) !== id) continue;
      const left = waiting.get(of(wire.to))! - 1;
      waiting.set(of(wire.to), left);
      if (left === 0) ready.push(of(wire.to));
    }
  }
  return done === waiting.size;
}

/** Where to move a fresh layout: onto its pinned elements, or to the corner the graph starts from now. */
function offsetTo(now: ReadonlyMap<string, Point>, fresh: ReadonlyMap<string, Point>, pinned: ReadonlySet<string>): Point {
  const held = [...pinned].filter((id) => fresh.has(id) && now.has(id));
  const along = (axis: "x" | "y") => held.length
    ? Math.round(held.reduce((sum, id) => sum + now.get(id)![axis] - fresh.get(id)![axis], 0) / held.length)
    : Math.round(Math.min(...[...fresh.keys()].map((id) => now.get(id)![axis])) - Math.min(...[...fresh.values()].map((point) => point[axis])));
  return { x: along("x"), y: along("y") };
}

function membersWithin(id: string, frames: readonly LevelElement[]): Set<string> {
  const found = new Set<string>();
  const queue = [id];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const member of frames.find((frame) => frame.id === at)?.members ?? []) {
      if (member === id || found.has(member)) continue;
      found.add(member);
      queue.push(member);
    }
  }
  return found;
}
