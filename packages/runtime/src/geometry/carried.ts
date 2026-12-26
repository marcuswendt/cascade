/**
 * What primitives own beside the topology, for the operations that drop, repeat,
 * reorder or join them: volume grids and packed copies. Grids and shapes are
 * shared, never copied.
 */
import { PRIMITIVE_KINDS, type Geometry, type PackedCopies, type Volume } from "@cascade/contracts";

import { gatherVolumes, volumeReader } from "./volumes.js";

const PACKED_KIND = PRIMITIVE_KINDS.indexOf("packed");

export interface Carried {
  readonly volumes?: readonly Volume[];
  readonly packed?: PackedCopies;
}

/**
 * For chosen primitives of `geometry`, in the order chosen: what they own. Call
 * it once for a geometry and then as often as there are choices.
 */
export function carriedReader(geometry: Geometry): (primitives: readonly number[]) => Carried {
  const volumeOf = volumeReader(geometry);
  const packedOf = packedReader(geometry);
  return (primitives) => ({ volumes: gatherVolumes(volumeOf, primitives), packed: packedOf(primitives) });
}

/** The entries of the chosen primitives, and only the shapes they use. */
function packedReader({ packed, topology }: Geometry): (primitives: readonly number[]) => PackedCopies | undefined {
  if (!packed) return () => undefined;
  const entryOf = new Int32Array(topology.kinds.length).fill(-1);
  let count = 0;
  topology.kinds.forEach((kind, primitive) => {
    if (kind === PACKED_KIND) entryOf[primitive] = count++;
  });
  return (primitives) => {
    const chosen: Copy[] = [];
    for (const primitive of primitives) {
      const entry = entryOf[primitive]!;
      if (entry !== -1) chosen.push({ from: packed, entry });
    }
    return gatherCopies(chosen);
  };
}

/** The packed copies of geometries joined in order. One shape object stays one shape. */
export function mergePacked(inputs: readonly Geometry[]): PackedCopies | undefined {
  const chosen: Copy[] = [];
  for (const { packed } of inputs)
    if (packed) for (let entry = 0; entry < packed.shape.length; entry += 1) chosen.push({ from: packed, entry });
  return gatherCopies(chosen);
}

interface Copy {
  readonly from: PackedCopies;
  readonly entry: number;
}

/** Shapes are numbered in the order they are first used. */
function gatherCopies(copies: readonly Copy[]): PackedCopies | undefined {
  if (copies.length === 0) return undefined;
  const numbers = new Map<Geometry, number>();
  const shape = new Int32Array(copies.length);
  const transforms = new Float64Array(copies.length * 9);
  copies.forEach(({ from, entry }, index) => {
    const used = from.shapes[from.shape[entry]!]!;
    let number = numbers.get(used);
    if (number === undefined) numbers.set(used, number = numbers.size);
    shape[index] = number;
    for (let value = 0; value < 9; value += 1) transforms[index * 9 + value] = from.transforms[entry * 9 + value]!;
  });
  return { shapes: [...numbers.keys()], shape, transforms };
}
