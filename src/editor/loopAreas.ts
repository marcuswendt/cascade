/**
 * The area behind each open loop on the canvas: which nodes it covers and the
 * outline around them. Only a block that can run has one; `loopBlocks` leaves
 * a half-wired one out.
 */
import { loopMembers } from '@/nodes/loopBoxes';
import type { LoopBlocks } from '@/nodes/graphHost';
import type { Node } from '@/nodes/Node';

export interface LoopArea {
  readonly end: Node;
  /** The Loop End, the Loop and all between, those of nested loops too. */
  readonly nodes: readonly Node[];
  /** 1, or one more than the deepest loop drawn inside it. */
  readonly level: number;
}

interface Box { x: number; y: number; width: number; height: number }

/** One area per loop, outer ones first so that nested ones are drawn over them. */
export function loopAreas(blocks: LoopBlocks<Node> | null): LoopArea[] {
  if (!blocks) return [];
  const inside = new Map([...blocks.bodies.keys()].map(end =>
    [end, [end, ...loopMembers(end, blocks)].filter(node => node.parent === end.parent)] as const));
  const level = (end: Node): number =>
    1 + Math.max(0, ...inside.get(end)!.filter(node => node !== end && inside.has(node)).map(level));
  return [...inside].map(([end, nodes]) => ({ end, nodes, level: level(end) })).sort((a, b) => b.level - a.level);
}

/** The convex outline around the boxes, as an SVG path. */
export function outline(boxes: readonly Box[]): string {
  const points = boxes
    .flatMap(({ x, y, width, height }) => [[x, y], [x + width, y], [x, y + height], [x + width, y + height]])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (from: number[][]) => {
    const line: number[][] = [];
    for (const p of from) {
      while (line.length > 1) {
        const [a, b] = line.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        line.pop();
      }
      line.push(p);
    }
    return line.slice(0, -1);
  };
  return points.length ? `M${[...half(points), ...half(points.reverse())].map(p => p.join(' ')).join('L')}Z` : '';
}
