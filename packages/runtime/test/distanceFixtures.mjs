/** Exact shapes on a distance grid, and how far a volume is from one. */
import assert from "node:assert/strict";
import { createVolume } from "@cascade/contracts";

export const VOXEL = 1 / 32;
export const sphere = (r) => (x, y, z) => Math.hypot(x, y, z) - r;
/** A box of half-sides a, b, c with its edges rounded outwards by `round`. */
export const box = (a, b = a, c = a, round = 0) => (x, y, z) => {
  const past = [Math.abs(x) - a, Math.abs(y) - b, Math.abs(z) - c];
  return Math.hypot(...past.map((value) => Math.max(value, 0))) + Math.min(0, Math.max(...past)) - round;
};
export const turned = (shape) => (x, y, z) => {
  const c = Math.cos(0.5), s = Math.sin(0.5);
  const X = c * x - s * y, Y = s * x + c * y;
  return shape(X, c * Y - s * z, s * Y + c * z);
};

/** Samples mid-voxel, `half` world units each way from the middle. */
export function field(shape, { half = 1, name = "distance", ...parts } = {}) {
  const n = Math.round((2 * half) / VOXEL), first = -half + VOXEL / 2;
  const data = new Float32Array(n ** 3);
  for (let at = 0; at < data.length; at += 1)
    data[at] = shape(first + (at % n) * VOXEL, first + (Math.floor(at / n) % n) * VOXEL, first + Math.floor(at / n / n) * VOXEL);
  return createVolume({ name, class: "distance", size: [n, n, n], origin: [first, first, first], voxelSize: VOXEL, data, ...parts });
}
/** Every sample and its world position. */
export function each({ size: [nx, ny], origin, voxelSize, axes, data }, visit) {
  data.forEach((value, at) => {
    const g = [at % nx, Math.floor(at / nx) % ny, Math.floor(at / nx / ny)];
    visit(value, ...[0, 1, 2].map((axis) => origin[axis] + voxelSize * (g[0] * axes[axis] + g[1] * axes[3 + axis] + g[2] * axes[6 + axis])));
  });
}
/** Errors in voxels: the worst anywhere, and the mean within 1.5 voxels of the surface. */
export function errors(volume, shape) {
  let worst = 0, sum = 0, count = 0;
  each(volume, (value, x, y, z) => {
    const truth = shape(x, y, z), error = Math.abs(value - truth) / volume.voxelSize;
    worst = Math.max(worst, error);
    if (Math.abs(truth) < 1.5 * volume.voxelSize) {
      sum += error;
      count += 1;
    }
  });
  return { worst, near: sum / count };
}
export function near(volume, shape, worst = 0.3, mean = 0.02) {
  const found = errors(volume, shape);
  assert.ok(found.worst < worst && found.near < mean, `worst ${found.worst}, near the surface ${found.near}`);
}
/** The space inside, each sample counting for the part of its voxel that is in. */
export const held = ({ data, voxelSize }) =>
  data.reduce((total, value) => total + Math.min(1, Math.max(0, 0.5 - value / voxelSize)), 0) * voxelSize ** 3;
export const at = (volume, ...place) => {
  let best = Infinity, found = NaN;
  each(volume, (value, x, y, z) => {
    const away = Math.hypot(x - place[0], y - place[1], z - place[2]);
    if (away < best) [best, found] = [away, value];
  });
  return found;
};
