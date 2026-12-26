/**
 * The faces that close a cut. A cut leaves loops of corners in a plane; an
 * outer loop runs counter-clockwise and a hole clockwise. A polygon cannot
 * hold a hole, so each hole is joined to its outer loop by a bridge: two edges
 * between the same two corners, one each way. The result is one polygon that
 * a mesh check, a boolean and the renderer all read as the shape with its hole.
 */

export interface Corner {
  readonly x: number;
  readonly y: number;
}

/** Twice the signed area of a, b, c: above zero when they turn left. */
const turn = (a: Corner, b: Corner, c: Corner): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

const area = (loop: readonly Corner[]): number =>
  loop.reduce((sum, a, index) => {
    const b = loop[(index + 1) % loop.length]!;
    return sum + (a.x - loop[0]!.x) * (b.y - loop[0]!.y) - (b.x - loop[0]!.x) * (a.y - loop[0]!.y);
  }, 0) / 2;

function inside(loop: readonly Corner[], { x, y }: Corner): boolean {
  let within = false;
  loop.forEach((a, index) => {
    const b = loop[(index + 1) % loop.length]!;
    if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)) within = !within;
  });
  return within;
}

/** Outer loops with their holes bridged in. A hole outside every loop is returned as it is. */
export function joinHoles<T extends Corner>(loops: readonly (readonly T[])[]): T[][] {
  const outers = loops.filter((loop) => area(loop) >= 0).map((loop) => ({ loop, size: area(loop), holes: [] as (readonly T[])[] }));
  const stray: T[][] = [];
  for (const hole of loops) {
    if (area(hole) >= 0) continue;
    const owner = outers
      .filter(({ loop }) => hole.filter((corner) => inside(loop, corner)).length * 2 > hole.length)
      .sort((a, b) => a.size - b.size)[0];
    if (owner) owner.holes.push(hole);
    else stray.push([...hole]);
  }
  return [...outers.map(({ loop, holes }) => bridge(loop, holes)), ...stray];
}

function bridge<T extends Corner>(outer: readonly T[], holes: readonly (readonly T[])[]): T[] {
  let polygon = [...outer];
  // From the right, so a corner to the right of the hole is always in sight.
  const waiting = holes
    .map((hole) => {
      const start = hole.reduce((best, corner, index) => (corner.x > hole[best]!.x ? index : best), 0);
      return [...hole.slice(start), ...hole.slice(0, start)];
    })
    .sort((a, b) => b[0]!.x - a[0]!.x);
  while (waiting.length > 0) {
    const hole = waiting.shift()!;
    const from = hole[0]!;
    const walls = [polygon, hole, ...waiting];
    const byDistance = polygon
      .map((corner, index) => ({ index, distance: (corner.x - from.x) ** 2 + (corner.y - from.y) ** 2 }))
      .sort((a, b) => a.distance - b.distance);
    const seen = byDistance.find(({ index }) => opensTowards(polygon, index, from) && walls.every((wall) => clear(wall, from, polygon[index]!)));
    // Only a cut that crosses itself has nothing in sight; the nearest corner still closes it.
    const at = (seen ?? byDistance[0]!).index;
    polygon = [...polygon.slice(0, at + 1), ...hole, from, ...polygon.slice(at)];
  }
  return polygon;
}

/** Does the line from a corner to a place start out inside the polygon? */
function opensTowards(polygon: readonly Corner[], index: number, to: Corner): boolean {
  const corner = polygon[index]!;
  const before = polygon[(index + polygon.length - 1) % polygon.length]!;
  const after = polygon[(index + 1) % polygon.length]!;
  const leftOfOut = turn(corner, after, to) > 0;
  const leftOfIn = turn(before, corner, to) > 0;
  return turn(before, corner, after) >= 0 ? leftOfOut && leftOfIn : leftOfOut || leftOfIn;
}

/** Does no edge of the loop cross or touch the line between two places, except at its ends? */
function clear(loop: readonly Corner[], from: Corner, to: Corner): boolean {
  const same = (a: Corner, b: Corner): boolean => a.x === b.x && a.y === b.y;
  return loop.every((a, index) => {
    const b = loop[(index + 1) % loop.length]!;
    if (same(a, from) || same(a, to)) return true;
    const sideOfA = turn(from, to, a);
    if (sideOfA === 0 && (a.x - from.x) * (a.x - to.x) + (a.y - from.y) * (a.y - to.y) < 0) return false;
    if (same(b, from) || same(b, to)) return true;
    return sideOfA * turn(from, to, b) >= 0 || turn(a, b, from) * turn(a, b, to) >= 0;
  });
}
