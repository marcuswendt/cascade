import {
  attributeArray,
  POSITION_ATTRIBUTE,
  PRIMITIVE_KINDS,
  type Attribute,
  type AttributeStorage,
  type Geometry,
} from "@cascade/contracts";

import { projectionMatrix, viewMatrix } from "../camera/index.js";
import { numericAttribute, positionAttribute, readElement } from "./attributes.js";
import { copyOnlyPoints, holdsSolidShape } from "./packed.js";
import { geometryBounds } from "./primitives.js";
import { claimedPoints, type DrawingSurface, type Layer, type Piece, type RenderOptions } from "./render.js";

/**
 * A geometry with packed copies as the renderer draws it: what `unpack` would
 * make, in the same order and at the same positions to the bit, but with one
 * copy in memory at a time. The arithmetic here is that of `transformGeometry`
 * and `transformGeometry3D`, which the pixel tests hold it to.
 */

const PACKED_KIND = PRIMITIVE_KINDS.indexOf("packed");

interface Shape {
  readonly geometry: Geometry;
  readonly data: ArrayLike<number>;
  readonly size: number;
  readonly storage: AttributeStorage;
  readonly colours: Attribute | undefined;
  readonly widths: Attribute | undefined;
  /** Points that get a dot. */
  readonly loose: readonly number[];
  /** Undefined for a shape with no points. */
  readonly box: { readonly min: readonly number[]; readonly max: readonly number[] } | undefined;
  /** A width of zero, which a canvas ignores, leaving the last stroke's in force. */
  readonly inherits: boolean;
  mirrored?: Int32Array;
}

/** What depends on a shape alone, kept for every copy and every frame. */
const shapes = new WeakMap<Geometry, Shape>();

function shapeOf(geometry: Geometry): Shape {
  let shape = shapes.get(geometry);
  if (shape) return shape;
  const { data, size, storage } = positionAttribute(geometry);
  const widths = numericAttribute(geometry.primitive.width, "primitive.width", [1]);
  const claimed = claimedPoints(geometry);
  const loose: number[] = [];
  for (let point = 0; point < geometry.pointCount; point += 1) if (!claimed[point]) loose.push(point);
  shape = {
    geometry,
    data: data as ArrayLike<number>,
    size,
    storage: storage as AttributeStorage,
    colours: numericAttribute(geometry.primitive.Cd, "primitive.Cd", [4]),
    widths,
    loose,
    box: geometryBounds(geometry),
    inherits: widths ? (widths.data as ArrayLike<number> & { includes(value: number): boolean }).includes(0) : false,
  };
  shapes.set(geometry, shape);
  return shape;
}

/** The vertices of a mirrored copy: each closed primitive's, first kept and the rest reversed. */
function reversed(shape: Shape): Int32Array {
  if (shape.mirrored) return shape.mirrored;
  const { vertexPoints, offsets, closed } = shape.geometry.topology;
  const out = vertexPoints.slice();
  closed.forEach((shut, primitive) => {
    if (shut) out.subarray(offsets[primitive]! + 1, offsets[primitive + 1]!).reverse();
  });
  return (shape.mirrored = out);
}

interface Copy {
  readonly primitive: number;
  readonly point: number;
  readonly shape: Shape;
}

export function packedLayer(geometry: Geometry, options: RenderOptions, surface: DrawingSurface): Layer {
  const { data, size } = positionAttribute(geometry);
  const { transforms, shape: shapeIndex, shapes: held } = geometry.packed!;
  const { kinds, offsets, vertexPoints } = geometry.topology;
  const flat = size === 2 && !holdsSolidShape(geometry);
  const copies: Copy[] = [];
  kinds.forEach((kind, primitive) => {
    if (kind !== PACKED_KIND) return;
    const shape = shapeOf(held[shapeIndex[copies.length]!]!);
    copies.push({ primitive, point: vertexPoints[offsets[primitive]!]!, shape });
  });
  const used = [...new Set(copies.map((copy) => copy.shape))];

  // As `unpack`: an attribute one source has, every element has, zero where it was not given.
  const ownColours = numericAttribute(geometry.primitive.Cd, "primitive.Cd", [4]);
  const ownWidths = numericAttribute(geometry.primitive.width, "primitive.width", [1]);
  const hasColour = !!ownColours || used.some((shape) => shape.colours);
  const hasWidth = !!ownWidths || used.some((shape) => shape.widths);
  const colourOf = (primitive: number): readonly number[] | undefined =>
    ownColours ? readElement(ownColours, primitive) : hasColour ? [0, 0, 0, 0] : undefined;
  const widthOf = (primitive: number): number | undefined =>
    ownWidths ? readElement(ownWidths, primitive)[0] : hasWidth ? 0 : undefined;

  // Each copy's box against the frame, widened by the widest mark that could reach in.
  const view = viewMatrix(options.camera);
  const projection = projectionMatrix(options.camera);
  let widest = Math.max(options.strokeWidth, options.pointRadius);
  for (const widths of [ownWidths, ...used.map((shape) => shape.widths)])
    for (let index = 0; index < (widths?.data.length ?? 0); index += 1)
      widest = Math.max(widest, widths!.data[index]!);
  const reachX = 1 + (2 * (widest + 2)) / surface.width;
  const reachY = 1 + (2 * (widest + 2)) / surface.height;
  // With widths that are inherited, what is skipped would change what follows.
  const cull = !(hasWidth && (used.some((shape) => shape.inherits) || copies.some((copy) => widthOf(copy.primitive) === 0)));

  const buffers = new Map<Shape, ReturnType<typeof attributeArray>>();

  /** Where the copy stands: its points and winding, or undefined when it cannot reach the frame. */
  const pose = (number: number): { data: ArrayLike<number>; size: number; vertexPoints: Int32Array } | undefined => {
    const { shape, point } = copies[number]!;
    const x = data[point * size]!;
    const y = data[point * size + 1]!;
    const z = size === 3 ? data[point * size + 2]! : 0;
    const t = number * 9;
    const a = transforms[t]!;
    const b = transforms[t + 1]!;
    const c = transforms[t + 2]!;
    const d = transforms[t + 3]!;
    const e = transforms[t + 4]!;
    const f = transforms[t + 5]!;
    const g = transforms[t + 6]!;
    const h = transforms[t + 7]!;
    const i = transforms[t + 8]!;
    const { box } = shape;
    if (!box) return undefined;
    if (cull) {
      // Bits: left, right, below, above, behind. One shared by all corners means unseen.
      let outside = 31;
      for (let corner = 0; corner < 8 && outside; corner += 1) {
        const px = (corner & 1 ? box.max : box.min)[0]!;
        const py = (corner & 2 ? box.max : box.min)[1]!;
        const pz = (corner & 4 ? box.max : box.min)[2] ?? 0;
        const wx = a * px + d * py + (flat ? 0 : g * pz) + x;
        const wy = b * px + e * py + (flat ? 0 : h * pz) + y;
        const wz = flat ? 0 : c * px + f * py + i * pz + z;
        const clip = (row: number) =>
          projection[row]! * (view[0]! * wx + view[4]! * wy + view[8]! * wz + view[12]!) +
          projection[4 + row]! * (view[1]! * wx + view[5]! * wy + view[9]! * wz + view[13]!) +
          projection[8 + row]! * (view[2]! * wx + view[6]! * wy + view[10]! * wz + view[14]!) +
          projection[12 + row]!;
        const cx = clip(0);
        const cy = clip(1);
        const cw = clip(3);
        outside &=
          (cx < -reachX * cw ? 1 : 0) | (cx > reachX * cw ? 2 : 0) |
          (cy < -reachY * cw ? 4 : 0) | (cy > reachY * cw ? 8 : 0) | (cw <= 0 ? 16 : 0);
      }
      if (outside) return undefined;
    }

    const count = shape.geometry.pointCount;
    const wide = flat ? 2 : 3;
    let out = buffers.get(shape);
    // A 2-wide shape is widened to doubles before it is turned in space.
    if (!out) buffers.set(shape, (out = attributeArray(!flat && shape.size === 2 ? "f64" : shape.storage, count * wide)));
    const from = shape.data;
    for (let index = 0; index < count; index += 1) {
      const px = from[index * shape.size]!;
      const py = from[index * shape.size + 1]!;
      if (flat) {
        out[index * 2] = a * px + d * py + x;
        out[index * 2 + 1] = b * px + e * py + y;
      } else {
        const pz = shape.size === 3 ? from[index * 3 + 2]! : 0;
        out[index * 3] = a * px + d * py + g * pz + x;
        out[index * 3 + 1] = b * px + e * py + h * pz + y;
        out[index * 3 + 2] = c * px + f * py + i * pz + z;
      }
    }
    const mirrored = !flat && a * (e * i - f * h) + d * (c * h - b * i) + g * (b * f - c * e) < 0;
    return { data: out, size: wide, vertexPoints: mirrored ? reversed(shape) : shape.geometry.topology.vertexPoints };
  };

  const copyPiece = (number: number): Piece | undefined => {
    const posed = pose(number);
    if (!posed) return undefined;
    const { shape, primitive: own } = copies[number]!;
    const { colours, widths } = shape;
    return {
      ...posed,
      source: shape.geometry,
      from: 0,
      to: shape.geometry.primitiveCount,
      solid: !flat,
      copy: true,
      colour: (primitive) => (colours ? readElement(colours, primitive) : colourOf(own)),
      width: (primitive) => (widths ? readElement(widths, primitive)[0] : widthOf(own)),
    };
  };

  /** The ordinary primitives from `from` up to `to`. */
  const run = (from: number, to: number): Piece => ({
    source: geometry,
    data: data as ArrayLike<number>,
    size,
    vertexPoints,
    from,
    to,
    solid: !flat,
    copy: false,
    colour: colourOf,
    width: (primitive) => widthOf(primitive),
  });

  return {
    solids: flat ? [] : [geometry, ...used.map((shape) => shape.geometry)],
    pieces: (visit) => {
      let next = 0;
      copies.forEach(({ primitive }, number) => {
        if (primitive > next) visit(run(next, primitive));
        next = primitive + 1;
        const piece = copyPiece(number);
        if (piece) visit(piece);
      });
      if (geometry.primitiveCount > next) visit(run(next, geometry.primitiveCount));
    },
    dots: (visit) => {
      const claimed = claimedPoints(geometry);
      const gone = copyOnlyPoints(geometry);
      // The copies standing on each point, in their own order: a list threaded through them.
      const first = new Int32Array(geometry.pointCount).fill(-1);
      const following = new Int32Array(copies.length);
      for (let number = copies.length - 1; number >= 0; number -= 1) {
        const { point, shape } = copies[number]!;
        if (shape.loose.length === 0) continue;
        following[number] = first[point]!;
        first[point] = number;
      }
      const whole = run(0, 0);
      for (let point = 0; point < geometry.pointCount; point += 1) {
        if (!claimed[point] && !gone[point]) visit(whole, point);
        for (let number = first[point]!; number !== -1; number = following[number]!) {
          const piece = copyPiece(number);
          if (piece) for (const dot of copies[number]!.shape.loose) visit(piece, dot);
        }
      }
    },
  };
}
