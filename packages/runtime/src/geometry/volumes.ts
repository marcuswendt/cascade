import { PRIMITIVE_KINDS, type Geometry, type Volume } from "@cascade/contracts";

const VOLUME_KIND = PRIMITIVE_KINDS.indexOf("volume");

/** The grid a primitive owns, or undefined when it is not a volume. */
export function volumeReader(geometry: Geometry): (primitive: number) => Volume | undefined {
  const { volumes } = geometry;
  if (!volumes) return () => undefined;
  const owned = new Map<number, Volume>();
  geometry.topology.kinds.forEach((kind, primitive) => {
    if (kind === VOLUME_KIND) owned.set(primitive, volumes[owned.size]!);
  });
  return (primitive) => owned.get(primitive);
}

/**
 * The grids of chosen primitives, in the order chosen, for an operation that
 * drops or reorders primitives. The grids are shared, never copied.
 */
export function gatherVolumes(read: (primitive: number) => Volume | undefined, primitives: readonly number[]): readonly Volume[] {
  return primitives.map(read).filter((volume) => volume !== undefined);
}

/** The middle of a volume's box, on one axis. */
export function volumeCentre({ origin, voxelSize, size, axes }: Volume, axis: number): number {
  let centre = origin[axis]!;
  for (let side = 0; side < 3; side += 1) centre += (voxelSize * (size[side]! - 1) * axes[side * 3 + axis]!) / 2;
  return centre;
}
