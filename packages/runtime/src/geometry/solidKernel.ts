/**
 * What Boolean and VolumeToMesh need from a solid-modelling kernel. The runtime names the
 * interface only: a host supplies the kernel as `assets.solids`
 * (`src/nodes/geo/manifoldKernel.ts`), the way it supplies image kernels, so
 * this package has no dependency and a graph without either loads nothing.
 */

export type SolidOperation = "union" | "intersect" | "subtract";

/** Triangles over shared vertices, closed and wound outwards. */
export interface SolidMesh {
  /** x, y, z per vertex. */
  readonly vertices: Float64Array;
  readonly triangles: Uint32Array;
  /**
   * A number of the caller's per triangle, reported back on what is left of it.
   * Triangles that share one, in the same mesh or not, are one flat face and
   * are merged where they touch, so only coplanar triangles may share.
   */
  readonly faces: Uint32Array;
}

export interface SolidKernel {
  /**
   * One evaluation over whole sets: the solids of `a` are joined, those of `b`
   * are joined, and the two are combined. Solids in a set may overlap.
   */
  combine(operation: SolidOperation, a: readonly SolidMesh[], b: readonly SolidMesh[]): Promise<SolidMesh>;
  /** Triangles of simple counter-clockwise polygons, concave ones included, as indices into each. Every edge survives. */
  triangulate(polygons: readonly (readonly (readonly [number, number])[])[]): Promise<readonly (readonly (readonly [number, number, number])[])[]>;
  /**
   * The surface where `value` passes zero, positive inside, sampled about once a
   * unit from `min` to `max` in whole numbers. The samples are the whole points
   * and the centres between them. `value` must be negative on the box's sides,
   * and finite; it is called for each sample, so it should be fast.
   */
  levelSet(value: (x: number, y: number, z: number) => number, min: readonly [number, number, number], max: readonly [number, number, number]): Promise<Omit<SolidMesh, "faces">>;
}
