import {
  attributeArray,
  createGeometry,
  isStringAttribute,
  PRIMITIVE_KINDS,
  type AnyAttribute,
  type AttributeSet,
  type AttributeStorage,
  type DetailValue,
  type ElementLevel,
  type Geometry,
  type Groups,
  type Mat3,
  type Mat4,
} from "@cascade/contracts";

import { defaultArray, geometryError, positionAttribute } from "./attributes.js";
import { widerStorage } from "./merge.js";
import { holdsSolidShape } from "./packed.js";
import { transformGeometry } from "./transform.js";
import { transformGeometry3D } from "./transform3d.js";

/**
 * Unpack: every packed copy as ordinary geometry, in the place the packed one
 * had among the points and primitives. Copy to Points with `pack` and then this
 * is Copy to Points without it, so a shape is moved by the same two functions,
 * which own the rules for normals, directions and mirrors.
 *
 * What a copy carries goes to every element of its shape: the attributes of its
 * point, vertex and primitive, and its groups. Where the shape has an attribute
 * of the same name the shape's wins, on every level. A merge fills an attribute
 * that packed copies lack with zeros, so the other way round merging them with
 * coloured geometry would unpack them black.
 *
 * Detail follows Merge: the geometry's own first, then what the shapes add.
 */

/** Bytes one unpack may fill. Beyond this the arrays may not fit in memory, or in one another's company. */
const MAX_BYTES = 4 * 2 ** 30;
/** Indices are 32-bit. */
const MAX_ELEMENTS = 2 ** 31 - 1;
const BYTES: Record<AttributeStorage, number> = { u8: 1, i32: 4, f32: 4, f64: 8 };
const PACKED_KIND = PRIMITIVE_KINDS.indexOf("packed");
const LEVELS = ["point", "vertex", "primitive"] as const;

type PerLevel<T> = Record<ElementLevel, T>;

/** One packed copy: its own element on each level, and where its shape's elements start in the result. */
interface Entry {
  readonly shape: Geometry;
  readonly number: number;
  readonly from: PerLevel<number>;
  readonly start: PerLevel<number>;
}

interface Plan {
  readonly entries: readonly Entry[];
  readonly count: PerLevel<number>;
  /** Where each element that is not a copy's goes; -1 for a copy's. */
  readonly kept: PerLevel<Float64Array>;
}

export function unpack(geometry: Geometry): Geometry {
  if (!geometry.packed) return geometry;
  const plan = planOf(geometry);
  const { entries, count, kept } = plan;
  const place = placer(geometry);
  // One placed copy of each shape in use: a turn can widen or retype an attribute.
  const samples = [...new Map(entries.map((entry) => [entry.shape, entry])).values()].map(place);
  const columns = Object.fromEntries(
    LEVELS.map((level) => [level, planColumns(geometry, samples, level, plan)]),
  ) as unknown as PerLevel<Column[]>;
  checkSize(plan, columns, geometry, samples);

  for (const level of LEVELS)
    for (const column of columns[level]) column.open(count[level]);
  const vertexPoints = new Int32Array(count.vertex);
  const offsets = new Int32Array(count.primitive + 1);
  const kinds = new Uint8Array(count.primitive);
  const closed = new Uint8Array(count.primitive);
  const pointGroups = openGroups(geometry, samples, "pointGroups", count.point);
  const primitiveGroups = openGroups(geometry, samples, "primitiveGroups", count.primitive);

  const { topology } = geometry;
  for (const level of LEVELS)
    kept[level].forEach((to, from) => {
      if (to !== -1) for (const column of columns[level]) column.repeat(geometry[level][column.name], from, to, 1);
    });
  kept.vertex.forEach((to, from) => {
    if (to !== -1) vertexPoints[to] = kept.point[topology.vertexPoints[from]!]!;
  });
  let vertices = 0;
  let copies = 0;
  // `offsets` holds each primitive's end, one along, so the leading 0 is there already.
  topology.kinds.forEach((kind, primitive) => {
    if (kind === PACKED_KIND) {
      vertices += entries[copies++]!.shape.vertexCount;
      return;
    }
    const to = kept.primitive[primitive]!;
    vertices += topology.offsets[primitive + 1]! - topology.offsets[primitive]!;
    offsets[to + 1] = vertices;
    kinds[to] = kind;
    closed[to] = topology.closed[primitive]!;
  });
  keepGroups(geometry.pointGroups, pointGroups, kept.point);
  keepGroups(geometry.primitiveGroups, primitiveGroups, kept.primitive);

  for (const entry of entries) {
    const { from, start } = entry;
    const copy = place(entry);
    for (const level of LEVELS) {
      const length = level === "point" ? copy.pointCount : level === "vertex" ? copy.vertexCount : copy.primitiveCount;
      for (const column of columns[level]) {
        const own = copy[level][column.name];
        if (own) column.write(own, start[level]);
        else column.repeat(geometry[level][column.name], from[level], start[level], length);
      }
    }
    const shape = copy.topology;
    for (let vertex = 0; vertex < copy.vertexCount; vertex += 1)
      vertexPoints[start.vertex + vertex] = shape.vertexPoints[vertex]! + start.point;
    for (let primitive = 0; primitive < copy.primitiveCount; primitive += 1)
      offsets[start.primitive + primitive + 1] = shape.offsets[primitive + 1]! + start.vertex;
    kinds.set(shape.kinds, start.primitive);
    closed.set(shape.closed, start.primitive);
    passGroups(geometry.pointGroups, copy.pointGroups, pointGroups, from.point, start.point, copy.pointCount);
    passGroups(geometry.primitiveGroups, copy.primitiveGroups, primitiveGroups, from.primitive, start.primitive, copy.primitiveCount);
  }

  const detail: Record<string, DetailValue> = { ...geometry.detail };
  for (const sample of samples)
    for (const [name, value] of Object.entries(sample.detail))
      if (!Object.prototype.hasOwnProperty.call(detail, name)) detail[name] = value;
  const attributes = (level: ElementLevel): AttributeSet =>
    Object.fromEntries(columns[level].map((column) => [column.name, column.close()]));
  return createGeometry({
    pointCount: count.point,
    point: attributes("point"),
    vertex: attributes("vertex"),
    primitive: attributes("primitive"),
    detail,
    topology: { vertexPoints, offsets, kinds, closed },
    pointGroups,
    primitiveGroups,
    volumes: geometry.volumes,
  });
}

/** Moves a shape to where its copy stands: in the plane when all of it is flat, else in space. */
function placer(geometry: Geometry): (entry: Entry) => Geometry {
  const { data, size } = positionAttribute(geometry);
  const { transforms } = geometry.packed!;
  const flat = size === 2 && !holdsSolidShape(geometry);
  return ({ shape, number, from }) => {
    const at = from.point * size;
    const x = data[at]!;
    const y = data[at + 1]!;
    const [a, b, c, d, e, f, g, h, i] = transforms.subarray(number * 9, number * 9 + 9) as unknown as Mat3;
    return flat
      ? transformGeometry(shape, [a, b, 0, d, e, 0, x, y, 1] as Mat3)
      : transformGeometry3D(shape, [a, b, c, 0, d, e, f, 0, g, h, i, 0, x, y, size === 3 ? data[at + 2]! : 0, 1] as unknown as Mat4);
  };
}

/** Counts only; nothing here grows with the result. */
function planOf({ pointCount, vertexCount, primitiveCount, topology, packed }: Geometry): Plan {
  const { offsets, vertexPoints, kinds } = topology;
  const { shapes, shape: shapeOf } = packed!;
  const kept = {
    point: new Float64Array(pointCount).fill(-1),
    vertex: new Float64Array(vertexCount).fill(-1),
    primitive: new Float64Array(primitiveCount).fill(-1),
  };
  const entries: Entry[] = [];
  /** Points of the shapes standing on each point; -1 where none does. */
  const room = new Float64Array(pointCount).fill(-1);
  const alsoUsed = new Uint8Array(pointCount);
  let vertices = 0;
  let primitives = 0;
  kinds.forEach((kind, primitive) => {
    const first = offsets[primitive]!;
    if (kind !== PACKED_KIND) {
      kept.primitive[primitive] = primitives++;
      for (let vertex = first; vertex < offsets[primitive + 1]!; vertex += 1) {
        kept.vertex[vertex] = vertices++;
        alsoUsed[vertexPoints[vertex]!] = 1;
      }
      return;
    }
    const number = entries.length;
    const shape = shapes[shapeOf[number]!]!;
    const point = vertexPoints[first]!;
    entries.push({
      shape,
      number,
      from: { point, vertex: first, primitive },
      start: { point: 0, vertex: vertices, primitive: primitives },
    });
    room[point] = Math.max(room[point]!, 0) + shape.pointCount;
    vertices += shape.vertexCount;
    primitives += shape.primitiveCount;
  });
  // A copy's point goes, unless ordinary geometry stands on it too.
  const next = new Float64Array(pointCount);
  let points = 0;
  for (let point = 0; point < pointCount; point += 1) {
    if (room[point] === -1 || alsoUsed[point]) kept.point[point] = points++;
    next[point] = points;
    points += Math.max(room[point]!, 0);
  }
  for (const { from, start, shape } of entries) {
    (start as { point: number }).point = next[from.point]!;
    next[from.point]! += shape.pointCount;
  }
  return { entries, count: { point: points, vertex: vertices, primitive: primitives }, kept };
}

/** Refuse before anything the size of the result is made. */
function checkSize({ entries, count }: Plan, columns: PerLevel<Column[]>, geometry: Geometry, samples: readonly Geometry[]): void {
  let bytes = count.vertex * 4 + count.primitive * 6;
  for (const level of LEVELS)
    for (const column of columns[level]) bytes += column.width * count[level];
  bytes += groupNames(geometry, samples, "pointGroups").length * count.point;
  bytes += groupNames(geometry, samples, "primitiveGroups").length * count.primitive;
  if (bytes <= MAX_BYTES && Math.max(count.point, count.vertex, count.primitive) <= MAX_ELEMENTS) return;
  const say = (value: number) => value.toLocaleString("en");
  geometryError(
    "unpack-size",
    `unpacking ${say(entries.length)} copies would make ${say(count.point)} points and ${say(count.primitive)} faces, about ${(bytes / 2 ** 30).toFixed(1)} GB, which is too large to hold; unpack fewer copies or a lighter shape`,
  );
}

/** One attribute of the result. `width` is its bytes per element. */
interface Column {
  readonly name: string;
  readonly width: number;
  open(count: number): void;
  /** One element of `from`, `length` times over. Without `from` they stay at the default or empty. */
  repeat(from: AnyAttribute | undefined, element: number, start: number, length: number): void;
  write(from: AnyAttribute, start: number): void;
  close(): AnyAttribute;
}

/** The union of the names, each as wide as Merge would make it. */
function planColumns(geometry: Geometry, samples: readonly Geometry[], level: ElementLevel, { kept }: Plan): Column[] {
  const own = geometry[level];
  const anyKept = kept[level].some((to) => to !== -1);
  const names = new Set([...samples.flatMap((sample) => Object.keys(sample[level])), ...Object.keys(own)]);
  return [...names].map((name) => {
    // A copy's own value only counts where some element will take it.
    const taken = anyKept || samples.some((sample) => !sample[level][name]);
    const sources = [taken ? own[name] : undefined, ...samples.map((sample) => sample[level][name])]
      .filter((attribute) => attribute !== undefined);
    const strings = sources.filter(isStringAttribute).length;
    if (strings > 0 && strings < sources.length)
      geometryError("attribute-conflict", `${level}.${name} is a string attribute in one place and numeric in another`);
    if (strings > 0) return stringColumn(name);
    return numericColumn(
      name,
      Math.max(...sources.map(({ size }) => size)),
      sources.map(({ storage }) => storage as AttributeStorage).reduce(widerStorage),
    );
  });
}

function numericColumn(name: string, size: number, storage: AttributeStorage): Column {
  let data = attributeArray(storage, 0);
  return {
    name,
    width: size * BYTES[storage],
    open: (count) => {
      data = defaultArray(name, storage, count * size);
    },
    repeat: (from, element, start, length) => {
      if (!from) return;
      for (let component = 0; component < from.size; component += 1) {
        const value = from.data[element * from.size + component]!;
        for (let index = start; index < start + length; index += 1) data[index * size + component] = value;
      }
    },
    write: (from, start) => {
      if (from.size === size) {
        data.set(from.data, start * size);
        return;
      }
      const count = from.data.length / from.size;
      for (let index = 0; index < count; index += 1)
        for (let component = 0; component < from.size; component += 1)
          data[(start + index) * size + component] = from.data[index * from.size + component]!;
    },
    close: () => ({ storage, size, data }),
  };
}

function stringColumn(name: string): Column {
  const values = [""];
  const codes = new Map([["", 0]]);
  const codeOf = (value: string): number => {
    let code = codes.get(value);
    if (code === undefined) {
      code = values.push(value) - 1;
      codes.set(value, code);
    }
    return code;
  };
  const tables = new Map<readonly string[], readonly number[]>();
  const readerOf = (from: AnyAttribute) => {
    const { table } = from as { readonly table: readonly string[] };
    let known = tables.get(table);
    if (!known) tables.set(table, (known = table.map(codeOf)));
    return (element: number) => known[from.data[element]!] ?? 0;
  };
  let data = new Int32Array(0);
  return {
    name,
    width: 4,
    open: (count) => {
      data = new Int32Array(count);
    },
    repeat: (from, element, start, length) => {
      if (from) data.fill(readerOf(from)(element), start, start + length);
    },
    write: (from, start) => {
      const read = readerOf(from);
      for (let index = 0; index < from.data.length; index += 1) data[start + index] = read(index);
    },
    // Renumbered by first use, as `createStringAttribute` numbers them.
    close: () => {
      const order = new Int32Array(values.length).fill(-1);
      const table: string[] = [];
      for (let index = 0; index < data.length; index += 1) {
        const code = data[index]!;
        if (order[code] === -1) order[code] = table.push(values[code]!) - 1;
        data[index] = order[code]!;
      }
      return { storage: "string", size: 1, data, table };
    },
  };
}

type GroupLevel = "pointGroups" | "primitiveGroups";

function groupNames(geometry: Geometry, samples: readonly Geometry[], level: GroupLevel): string[] {
  return [...new Set([geometry, ...samples].flatMap((item) => Object.keys(item[level])))];
}

function openGroups(geometry: Geometry, samples: readonly Geometry[], level: GroupLevel, count: number): Record<string, Uint8Array> {
  return Object.fromEntries(groupNames(geometry, samples, level).map((name) => [name, new Uint8Array(count)]));
}

function keepGroups(from: Groups, to: Record<string, Uint8Array>, kept: Float64Array): void {
  for (const [name, mask] of Object.entries(from))
    kept.forEach((place, element) => {
      if (place !== -1) to[name]![place] = mask[element]!;
    });
}

/** A copy's elements are in the shape's groups, and in every group the copy itself is in. */
function passGroups(own: Groups, shape: Groups, to: Record<string, Uint8Array>, element: number, start: number, length: number): void {
  for (const [name, mask] of Object.entries(shape)) to[name]!.set(mask, start);
  for (const [name, mask] of Object.entries(own)) if (mask[element]) to[name]!.fill(1, start, start + length);
}
