/**
 * What a boolean needs from a solid-modelling kernel. The runtime names the
 * interface only: a host supplies the kernel as `assets.solids`
 * (`src/nodes/geo/manifoldKernel.ts`), the way it supplies image kernels, so
 * this package has no dependency and a graph without a boolean loads nothing.
 */

export type SolidOperation = "union" | "intersect" | "subtract";

/** Triangles over shared vertices, closed and wound outwards. */
export interface SolidMesh {
  /** Numbers per vertex: x, y, z, then any values to interpolate. */
  readonly stride: number;
  readonly vertices: Float64Array;
  readonly triangles: Uint32Array;
}

export interface SolidInput extends SolidMesh {
  /**
   * A number of the caller's, reported back on the triangles that came from
   * this mesh. Meshes may share one.
   */
  readonly origin: number;
  /**
   * One per triangle, reported back on what is left of it. Touching triangles
   * that share an origin and a face are treated as one flat face and may be
   * merged, so only coplanar triangles may share.
   */
  readonly faces: Uint32Array;
}

export interface SolidResult extends SolidMesh {
  /** The input face behind each triangle. Read it with the run's `origin`. */
  readonly faces: Uint32Array;
  /** Consecutive triangles with one origin, `start` to `end` (exclusive). */
  readonly runs: readonly { readonly origin: number; readonly start: number; readonly end: number }[];
  /** Vertices that are one point but differ past x, y, z: `mergeFrom[i]` is the same point as `mergeTo[i]`. */
  readonly mergeFrom: Uint32Array;
  readonly mergeTo: Uint32Array;
}

export interface SolidKernel {
  /**
   * One evaluation over whole sets: the solids of `a` are joined, those of `b`
   * are joined, and the two are combined. Solids in a set may overlap.
   */
  combine(operation: SolidOperation, a: readonly SolidInput[], b: readonly SolidInput[]): Promise<SolidResult>;
  /** Triangles of simple counter-clockwise polygons, concave ones included, as indices into each. Every edge survives. */
  triangulate(polygons: readonly (readonly (readonly [number, number])[])[]): Promise<readonly (readonly (readonly [number, number, number])[])[]>;
}
