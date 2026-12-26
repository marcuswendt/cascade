/**
 * Geometry operations. Environment-neutral arithmetic over the `geometry`
 * contract type: no DOM, no Node, no dependencies.
 *
 * The types, the interchange form and the codec live in
 * `packages/contracts/src/geometry.ts`, and its header carries the
 * copy-on-write rule and the one runtime interaction worth knowing about.
 * Everything that computes lives here, so that a Studio preview or a
 * compatibility node adapts these semantics rather than forking them.
 */
export * from "./attributeFill.js";
export * from "./attributeTransfer.js";
export * from "./attributes.js";
export * from "./boolean.js";
export * from "./builder.js";
export * from "./clean.js";
export * from "./clip.js";
export * from "./combineVolumes.js";
export * from "./connectivity.js";
export * from "./convertVolume.js";
export * from "./copy.js";
export * from "./unpack.js";
export * from "./cubic.js";
export * from "./deform.js";
export * from "./delete.js";
export * from "./elementExpression.js";
export * from "./faces.js";
export * from "./fillHoles.js";
export * from "./fuse.js";
export * from "./generate.js";
export * from "./groupCreate.js";
export * from "./groupPattern.js";
export * from "./groups.js";
export * from "./import/index.js";
export * from "./matrix.js";
export * from "./measure.js";
export * from "./merge.js";
export * from "./meshCheck.js";
export * from "./meshToVolume.js";
export * from "./mirror.js";
export * from "./mountain.js";
export * from "./nearest.js";
export * from "./normals.js";
export * from "./pieces.js";
export * from "./pointsToVolume.js";
export * from "./polyExtrude.js";
export * from "./primitives.js";
export * from "./promote.js";
export * from "./ray.js";
export * from "./rects.js";
export * from "./reduce.js";
export * from "./remesh.js";
export * from "./resample.js";
export * from "./reshapeVolume.js";
export * from "./revolve.js";
export * from "./scatter.js";
export * from "./solidKernel.js";
export * from "./solids.js";
export * from "./subdivide.js";
export * from "./svg.js";
export * from "./sweep.js";
export * from "./transform.js";
export * from "./transform3d.js";
export * from "./volumeToMesh.js";
