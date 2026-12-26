/**
 * What a face is made of, and which way its corners face: read only where a
 * scene has lights. The names are Houdini's: `rough`, `metallic` and `Ce`, the
 * light a face gives off, on primitives as `Cd` is. `N` on vertices or points
 * makes a face smooth. No GPU and no DOM here.
 */
import { isStringAttribute, type AnyAttribute, type Attribute, type Geometry } from '@cascade/contracts';
import { attributeDefault } from '../attributes.js';

/** Words to a material: `Ce` as three floats, then rough and metallic as 16 bits each. */
const MATERIAL_WORDS = 4;

export const MATERIAL_NAMES = ['rough', 'metallic', 'Ce'] as const;

/** A corner without a normal, which takes its face's. No packed normal has these bits. */
const NO_NORMAL = 0x80008000;

/** Text says nothing here, and is passed over. */
const numbers = (attribute: AnyAttribute | undefined): Attribute | undefined =>
  attribute && !isStringAttribute(attribute) && attribute.size > 0 ? attribute : undefined;

/** One bit for each of `MATERIAL_NAMES` the primitives have. */
export const materialsOf = ({ primitive }: Geometry): number =>
  MATERIAL_NAMES.reduce((bits, name, i) => (numbers(primitive[name]) ? bits | (1 << i) : bits), 0);

const share = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 65535);

/** Writes the material of a primitive as the `to`th; undefined where the geometry has none. */
export function materialWriter(geometry: Geometry, count: number): { data: Uint32Array; write(primitive: number, to: number): void } | undefined {
  if (materialsOf(geometry) === 0) return undefined;
  const [rough, metallic, glow] = MATERIAL_NAMES.map((name) => numbers(geometry.primitive[name]));
  const data = new Uint32Array(count * MATERIAL_WORDS);
  const floats = new Float32Array(data.buffer);
  const one = (attribute: Attribute | undefined, name: string, primitive: number) =>
    share(attribute ? attribute.data[primitive * attribute.size]! : attributeDefault(name));
  return {
    data,
    write(primitive, to) {
      const at = to * MATERIAL_WORDS;
      // One number glows grey.
      for (let c = 0; glow && c < 3; c += 1) {
        const value = glow.data[primitive * glow.size + Math.min(c, glow.size - 1)]!;
        floats[at + c] = value > 0 ? Math.min(value, 1e6) : 0;
      }
      data[at + 3] = one(rough, 'rough', primitive) | (one(metallic, 'metallic', primitive) << 16);
    },
  };
}

/** The packed normal of a corner, a vertex's own before its point's; undefined where the geometry has none. */
export function cornerNormals({ vertex, point, topology }: Geometry): ((corner: number) => number) | undefined {
  const [own, shared] = [vertex.N, point.N].map((one) => (numbers(one)?.size === 3 ? numbers(one)!.data : undefined));
  if (!own && !shared) return undefined;
  return (corner) => {
    const mine = own ? packNormal(own, corner * 3) : NO_NORMAL;
    return mine === NO_NORMAL && shared ? packNormal(shared, topology.vertexPoints[corner]! * 3) : mine;
  };
}

/** Octahedral, 16 bits each way: a few thousandths of a degree out. */
function packNormal(data: ArrayLike<number>, at: number): number {
  const x = data[at]!;
  const y = data[at + 1]!;
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(data[at + 2]!);
  if (!(sum > 0 && sum < Infinity)) return NO_NORMAL;
  let u = x / sum;
  let v = y / sum;
  if (data[at + 2]! < 0) [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
  return ((Math.round(u * 32767) & 0xffff) | (Math.round(v * 32767) << 16)) >>> 0;
}

/** Reads them back. Needs `Place` of `scene.ts` and `unit` and `turned` of `drawFaces.ts`. */
export const MATERIAL = /* wgsl */ `
fn cornerNormal(bits: u32) -> vec3f {
  let e = unpack2x16snorm(bits);
  let z = 1 - abs(e.x) - abs(e.y);
  let fold = max(-z, 0.0);
  return vec3f(e.x - select(-fold, fold, e.x >= 0), e.y - select(-fold, fold, e.y >= 0), z);
}
/** Of a corner in view space, on the side of its face that is seen; the face's own where it has none. */
fn smoothNormal(bits: u32, place: Place, view: mat4x4f, face: vec3f) -> vec3f {
  if (bits == ${NO_NORMAL}u) { return face; }
  let own = unit((view * vec4f(unit(turned(place, cornerNormal(bits))), 0)).xyz);
  if (all(own == vec3f(0))) { return face; }
  return select(own, -own, dot(own, face) < 0);
}
`;
