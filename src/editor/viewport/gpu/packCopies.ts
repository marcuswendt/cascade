/**
 * Packed copies as the arrays the graphics card draws from: each shape once, and
 * a place for every copy. Which colour and width a copy has is `copies.ts`'s to
 * say in the runtime. No GPU and no DOM here.
 */
import { PRIMITIVE_KINDS, type Geometry } from '@cascade/contracts';
import { copyOnlyPoints, holdsSolidShape, numericAttribute, surfaceFaces } from '@cascade/runtime/shade';
import { packFaces, recentre, type FacePack } from './packFaces';
import { packLines, SEGMENT_WORDS, type LinePack, type LineStyle } from './packLines';

/**
 * Words in a place: where the shape's x, y and z go and then its middle, three
 * floats each; the colour as four half floats, which a colour brighter than 1
 * needs; the width in pixels; and one unused.
 */
export const PLACE_WORDS = 16;

/** A shape's own faces and lines, whatever copies there are of it. */
export interface ShapePack {
  faces?: FacePack;
  lines?: LinePack;
}

/** The copies of one shape, together in `places` and in their own order. */
export interface CopyGroup {
  /** Which of the geometry's shapes. */
  shape: number;
  first: number;
  count: number;
  /** The copy's colour is used, the shape having none. */
  coloured: boolean;
}

export interface CopyPack {
  /** As in `FacePack`, for the copies together. */
  origin: readonly [number, number, number];
  radius: number;
  places: Float32Array;
  groups: readonly CopyGroup[];
  /** What the geometry holds besides copies, to be packed as an ordinary one. */
  rest?: Geometry;
}

const PACKED_KIND = PRIMITIVE_KINDS.indexOf('packed');

/** Whether the geometry is drawn as solid. Copies of flat shapes on 2D points stay flat, and are only stroked. */
export const isSolid = (geometry: Geometry): boolean => geometry.point.P!.size > 2 || holdsSolidShape(geometry);

/** Two-wide points at z = 0, so that faces made of them are shaded among solid ones. */
function spatial(geometry: Geometry): Geometry {
  const { data, size } = geometry.point.P!;
  if (size > 2) return geometry;
  const from = data as ArrayLike<number>;
  const wide = new Float64Array(geometry.pointCount * 3);
  for (let point = 0; point < geometry.pointCount; point += 1) {
    wide[point * 3] = from[point * 2]!;
    wide[point * 3 + 1] = from[point * 2 + 1]!;
  }
  return { ...geometry, point: { P: { storage: 'f64', size: 3, data: wide } } } as Geometry;
}

export function packShape(shape: Geometry, solid: boolean, style: LineStyle): ShapePack {
  const posed = solid ? spatial(shape) : shape;
  return { faces: packFaces(posed), lines: packLines(posed, style, true) };
}

/** `shapes` are the geometry's own, packed, in its order. */
export function packCopies(geometry: Geometry, shapes: readonly ShapePack[], style: LineStyle): CopyPack {
  const { transforms, shape: shapeOf, shapes: held } = geometry.packed!;
  const { kinds, offsets, vertexPoints } = geometry.topology;
  const { data: raw, size } = geometry.point.P!;
  const data = raw as ArrayLike<number>;
  const solid = isSolid(geometry);
  const count = shapeOf.length;

  const counts = new Uint32Array(held.length);
  for (const index of shapeOf) counts[index]! += 1;
  const used = held.filter((_, index) => counts[index]! > 0);
  const colours = numericAttribute(geometry.primitive.Cd, 'primitive.Cd', [4]);
  const widths = numericAttribute(geometry.primitive.width, 'primitive.width', [1]);
  // An attribute one source has, every element has, zero where it was not given.
  const hasColour = !!colours || used.some((shape) => shape.primitive.Cd);
  const hasWidth = !!widths || used.some((shape) => shape.primitive.width);

  const groups: CopyGroup[] = [];
  const next = new Uint32Array(held.length);
  let first = 0;
  held.forEach((shape, index) => {
    next[index] = first;
    if (counts[index]! > 0) groups.push({ shape: index, first, count: counts[index]!, coloured: hasColour && !shape.primitive.Cd });
    first += counts[index]!;
  });

  // What a shape does to the width in force: the last it sets itself, and whether it strokes anything.
  const about = shapes.map(({ faces, lines }, index) => ({
    origin: (faces ?? lines)?.origin ?? [0, 0, 0],
    radius: faces?.radius ?? 0,
    strokes: !!lines && lines.strokes > 0,
    ownWidths: !!held[index]!.primitive.width,
    last: lines && lines.strokes > 0 ? new Float32Array(lines.segments.buffer, lines.segments.byteOffset)[lines.strokes * SEGMENT_WORDS - 1]! : 0,
  }));

  const places = new Float32Array(count * PLACE_WORDS);
  const words = new Uint32Array(places.buffer);
  const middles = new Float64Array(count * 3);
  const surface = solid ? surfaceFaces(geometry) : undefined;
  const ordinary: number[] = [];
  const ordinaryWidths: number[] = [];
  const asked = (primitive: number) => (widths ? widths.data[primitive]! : hasWidth ? 0 : style.strokeWidth);
  // A canvas ignores a width that is not above zero, and keeps the last one.
  let wide = style.strokeWidth;
  const inForce = (width: number) => (width > 0 && width < Infinity ? width : wide);
  let reach = 0;
  let copy = 0;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    if (kinds[primitive] !== PACKED_KIND) {
      const width = inForce(asked(primitive));
      ordinary.push(primitive);
      ordinaryWidths.push(width);
      if (offsets[primitive + 1]! - offsets[primitive]! >= 2 && !surface?.[primitive]) wide = width;
      continue;
    }
    const index = shapeOf[copy]!;
    const { origin, radius, strokes, ownWidths, last } = about[index]!;
    const to = next[index]!++;
    const at = to * PLACE_WORDS;
    const from = copy * 9;
    const point = vertexPoints[offsets[primitive]!]! * size;
    let square = 0;
    for (let axis = 0; axis < 3; axis += 1) {
      // Flat copies keep to their plane.
      const flat = !solid && axis === 2;
      let middle = axis < size ? data[point + axis]! : 0;
      for (let side = 0; side < 3; side += 1) {
        const along = flat ? 0 : transforms[from + side * 3 + axis]!;
        places[at + side * 3 + axis] = along;
        middle += along * origin[side]!;
        square += along * along;
      }
      middles[to * 3 + axis] = middle;
    }
    reach = Math.max(reach, Math.sqrt(square) * radius);
    if (colours) {
      const own = primitive * 4;
      words[at + 12] = half(colours.data[own]!) | (half(colours.data[own + 1]!) << 16);
      words[at + 13] = half(colours.data[own + 2]!) | (half(colours.data[own + 3]!) << 16);
    }
    const width = ownWidths ? wide : inForce(asked(primitive));
    places[at + 14] = width;
    if (strokes) wide = ownWidths ? last || wide : width;
    copy += 1;
  }
  const { positions, origin, radius } = recentre(middles, 3, count);
  for (let place = 0; place < count; place += 1)
    for (let axis = 0; axis < 3; axis += 1) places[place * PLACE_WORDS + 9 + axis] = positions[place * 3 + axis]!;

  return { origin, radius: radius + reach, places, groups, rest: restOf(geometry, solid, ordinary, hasColour, hasWidth ? ordinaryWidths : undefined) };
}

/** The geometry without its copies and the points that only place them; undefined where nothing is left. */
function restOf(geometry: Geometry, solid: boolean, primitives: readonly number[], hasColour: boolean, widths: readonly number[] | undefined): Geometry | undefined {
  const { kinds, offsets, vertexPoints, closed } = geometry.topology;
  const gone = copyOnlyPoints(geometry);
  const kept: number[] = [];
  const renumbered = new Int32Array(geometry.pointCount);
  for (let point = 0; point < geometry.pointCount; point += 1)
    if (!gone[point]) renumbered[point] = kept.push(point) - 1;
  if (kept.length === 0) return undefined;
  const { data, size } = geometry.point.P!;
  const from = data as ArrayLike<number>;
  const points = new Float64Array(kept.length * size);
  kept.forEach((point, to) => {
    for (let axis = 0; axis < size; axis += 1) points[to * size + axis] = from[point * size + axis]!;
  });
  const vertices: number[] = [];
  const ends = [0];
  for (const primitive of primitives) {
    for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1) vertices.push(renumbered[vertexPoints[vertex]!]!);
    ends.push(vertices.length);
  }
  const cd = geometry.primitive.Cd?.data as ArrayLike<number> | undefined;
  const colours = new Float32Array(hasColour ? primitives.length * 4 : 0);
  if (cd) primitives.forEach((primitive, to) => { for (let i = 0; i < 4; i += 1) colours[to * 4 + i] = cd[primitive * 4 + i]!; });
  const rest = {
    ...geometry,
    packed: undefined,
    volumes: undefined,
    pointCount: kept.length,
    primitiveCount: primitives.length,
    vertexCount: vertices.length,
    point: { P: { storage: 'f64', size, data: points } },
    vertex: {},
    primitive: {
      ...(hasColour && { Cd: { storage: 'f32', size: 4, data: colours } }),
      ...(widths && { width: { storage: 'f32', size: 1, data: Float32Array.from(widths) } }),
    },
    topology: {
      vertexPoints: Int32Array.from(vertices),
      offsets: Int32Array.from(ends),
      kinds: Uint8Array.from(primitives, (primitive) => kinds[primitive]!),
      closed: Uint8Array.from(primitives, (primitive) => closed[primitive]!),
    },
  } as unknown as Geometry;
  return solid ? spatial(rest) : rest;
}

/** A colour's value as the bits of a half float; nothing below zero is asked for. */
function half(value: number): number {
  if (!(value > 0)) return 0;
  if (value >= 65504) return 0x7bff;
  const power = Math.max(-14, Math.floor(Math.log2(value)));
  // A fraction that rounds up to 1024 carries into the power, as it should.
  return ((power + 15) << 10) + Math.round((value / 2 ** power) * 1024) - 1024;
}
