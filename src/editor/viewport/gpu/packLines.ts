/**
 * A geometry's lines and dots as the arrays the graphics card draws from. Which
 * primitives are stroked, which points are loose, and every colour and width are
 * `render.ts`'s to say. No GPU and no DOM here.
 */
import type { Color, Geometry } from '@cascade/contracts';
import { plainLayer, type RenderOptions } from '@cascade/runtime/render';
import { surfaceFaces } from '@cascade/runtime/shade';
import { byte, recentre } from './packFaces';

export interface LinePack {
  /** As in `FacePack`. */
  origin: readonly [number, number, number];
  /** Three for each point. */
  positions: Float32Array;
  /**
   * Six for each segment, in the order they are drawn: the point before it on
   * its path, its own two, the one after, its colour as 8-bit RGBA with red
   * lowest, and its width in pixels as the bits of a float. A dot goes from a
   * point to itself. `NO_POINT` where the path has no such point.
   */
  segments: Uint32Array;
  /** How many of them are lines. The dots come after. */
  strokes: number;
}

export const NO_POINT = 0xffffffff;
export const SEGMENT_WORDS = 6;

export type LineStyle = Pick<RenderOptions, 'stroke' | 'strokeWidth' | 'pointRadius' | 'drawPoints'>;

/**
 * Undefined where the geometry has neither lines nor dots. A shape `inCopies` has
 * a width of 0 where a copy of it is to say.
 */
export function packLines(geometry: Geometry, style: LineStyle, inCopies = false): LinePack | undefined {
  const position = geometry.point.P;
  if (!position || position.storage === 'string') return undefined;
  const layer = plainLayer(geometry);
  const { offsets, closed } = geometry.topology;
  const surface = layer.solids.length > 0 ? surfaceFaces(geometry) : undefined;
  const isStroked = (primitive: number) => offsets[primitive + 1]! - offsets[primitive]! >= 2 && !surface?.[primitive];
  const dotted = style.drawPoints && style.pointRadius > 0;

  let most = dotted ? geometry.pointCount : 0;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1)
    if (isStroked(primitive)) most += offsets[primitive + 1]! - offsets[primitive]!;
  if (most === 0) return undefined;
  const segments = new Uint32Array(most * SEGMENT_WORDS);
  const widths = new Float32Array(segments.buffer);
  let at = 0;
  const add = (before: number, from: number, to: number, after: number, colour: number, width: number) => {
    segments[at] = before;
    segments[at + 1] = from;
    segments[at + 2] = to;
    segments[at + 3] = after;
    segments[at + 4] = colour;
    widths[at + 5] = width;
    at += SEGMENT_WORDS;
  };

  const plain = packed(style.stroke);
  layer.pieces(({ data, size, vertexPoints, colour, width }) => {
    const same = (a: number, b: number) => {
      for (let axis = 0; axis < Math.min(size, 3); axis += 1)
        if (data[a * size + axis] !== data[b * size + axis]) return false;
      return true;
    };
    // A canvas ignores a width that is not above zero, and keeps the last one.
    const unset = inCopies ? 0 : style.strokeWidth;
    let wide = unset;
    let path = new Uint32Array(16);
    for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
      if (!isStroked(primitive)) continue;
      const own = colour(primitive);
      const shade = own ? packed(own) : plain;
      const asked = width(primitive) ?? unset;
      if (asked > 0 && asked < Infinity) wide = asked;

      // The path without steps of no length, which have no direction to join.
      const end = offsets[primitive + 1]!;
      let count = 0;
      if (path.length < end - offsets[primitive]!) path = new Uint32Array((end - offsets[primitive]!) * 2);
      for (let vertex = offsets[primitive]!; vertex < end; vertex += 1)
        if (count === 0 || !same(path[count - 1]!, vertexPoints[vertex]!)) path[count++] = vertexPoints[vertex]!;
      while (closed[primitive] === 1 && count > 1 && same(path[0]!, path[count - 1]!)) count -= 1;
      // Two points and back is the one line twice.
      const ring = closed[primitive] === 1 && count > 2;
      if (count === 1) add(NO_POINT, path[0]!, path[0]!, NO_POINT, shade, wide);
      for (let i = 0; i < (ring ? count : count - 1); i += 1)
        add(
          i > 0 ? path[i - 1]! : ring ? path[count - 1]! : NO_POINT,
          path[i]!,
          path[(i + 1) % count]!,
          i + 2 < count ? path[i + 2]! : ring ? path[(i + 2) % count]! : NO_POINT,
          shade,
          wide,
        );
    }
  });
  const strokes = at / SEGMENT_WORDS;
  if (dotted) layer.dots((_, point) => add(NO_POINT, point, point, NO_POINT, plain, style.pointRadius * 2));
  if (at === 0) return undefined;
  const { positions, origin } = recentre(position.data as ArrayLike<number>, position.size, geometry.pointCount);
  return { origin, positions, segments: segments.subarray(0, at), strokes };
}

function packed(colour: Color | readonly number[]): number {
  const [r, g, b, a = 1] = colour as readonly number[];
  return ((byte(a) << 24) | (byte(b!) << 16) | (byte(g!) << 8) | byte(r!)) >>> 0;
}
