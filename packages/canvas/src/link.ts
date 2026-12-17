/**
 * Where a line annotation's ends are drawn, and how its Link mark looks.
 *
 * An end with `from` / `to` set follows that element: it sits where the line
 * between the two anchors leaves the element's box, so it moves with the
 * element. An end without one, or naming an element not drawn at this level,
 * keeps the line's own `position` / `endPosition`.
 */
import type { LineLink, LinkMark } from './types';

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

type LineGeometry = LineLink & { id?: string; position: Point; endPosition?: Point };
type AnnotationGeometry = {
  id: string;
  type: string;
  position: Point;
  size?: { width: number; height: number };
  endPosition?: Point;
  points?: Point[];
};

/** Fallback sizes of annotations without a `size` (also the canvas's content bounds). */
export function annotationBox(annotation: AnnotationGeometry): Box {
  const { x, y } = annotation.position;
  if (annotation.type === 'Line') {
    const end = annotation.endPosition ?? annotation.position;
    return spanning([annotation.position, end]);
  }
  if (annotation.type === 'Polyline') {
    return annotation.points?.length ? spanning(annotation.points) : { x, y, width: 0, height: 0 };
  }
  const width = annotation.size?.width || (annotation.type === 'Text' ? 540 : annotation.type === 'Image' ? 200 : 300);
  const height = annotation.size?.height || (annotation.type === 'Text' ? 60 : annotation.type === 'Image' ? 150 : 200);
  return { x, y, width, height };
}

function spanning(points: Point[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The boxes a link can attach to, by element id: nodes at an approximate card size, then annotations. */
export function elementBoxes(
  nodes: readonly { id: string; x: number; y: number }[],
  annotations: readonly AnnotationGeometry[],
  nodeSize: { width: number; height: number },
): Map<string, Box> {
  const boxes = new Map<string, Box>();
  for (const node of nodes) boxes.set(node.id, { x: node.x, y: node.y, ...nodeSize });
  for (const annotation of annotations) boxes.set(annotation.id, annotationBox(annotation));
  return boxes;
}

const centre = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** Where the segment from the box's centre toward `toward` crosses its edge; the centre when `toward` is inside. */
export function edgeToward(box: Box, toward: Point): Point {
  const c = centre(box);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  const tx = dx === 0 ? Infinity : box.width / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : box.height / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  if (!(t < 1)) return c;
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/** The drawn ends of a line: following `from` / `to` where they name a box, its own geometry otherwise. */
export function linkEnds(line: LineGeometry, boxes: ReadonlyMap<string, Box>): { start: Point; end: Point } {
  const fromBox = line.from && line.from !== line.id ? boxes.get(line.from) : undefined;
  const toBox = line.to && line.to !== line.id ? boxes.get(line.to) : undefined;
  const ownStart = line.position;
  const ownEnd = line.endPosition ?? line.position;
  const startAnchor = fromBox ? centre(fromBox) : ownStart;
  const endAnchor = toBox ? centre(toBox) : ownEnd;
  return {
    start: fromBox ? edgeToward(fromBox, endAnchor) : ownStart,
    end: toBox ? edgeToward(toBox, startAnchor) : ownEnd,
  };
}

/**
 * How each mark draws. `open` is the plain line every graph had before Links,
 * so an old graph looks the same; `picked` is the accent colour and heavier;
 * `dropped` is dashed, faded, and its label struck through.
 */
export function linkMarkStyle(mark: LinkMark | undefined): {
  mark: LinkMark;
  color?: string;
  widthBoost: number;
  dash?: string;
  opacity: number;
} {
  if (mark === 'picked') return { mark, color: 'var(--accent)', widthBoost: 1, opacity: 1 };
  if (mark === 'dropped') return { mark, dash: '6 4', widthBoost: 0, opacity: 0.45 };
  return { mark: 'open', widthBoost: 0, opacity: 1 };
}
