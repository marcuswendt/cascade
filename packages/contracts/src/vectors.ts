/**
 * Vector tuple types: a leaf module so camera, color and scene can name them
 * without importing values.ts, which imports those three back. values.ts
 * re-exports everything here, so the public surface is unchanged.
 */
export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];
export type Vec2i = Vec2;
export type Vec3i = Vec3;
export type Vec4i = Vec4;
