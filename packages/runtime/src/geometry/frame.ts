import { asScene, POSITION_ATTRIBUTE, type Camera, type Geometry, type Vec3 } from "@cascade/contracts";

import { cameraBasis, frameAspect } from "../camera/index.js";
import { copyOnlyPoints, packedBoxes } from "./packed.js";
import { geometryBounds } from "./primitives.js";
import { volumeBounds } from "./volumes.js";

type Visit = (x: number, y: number, z: number) => void;

/** Every point, and the corners of a box around each volume and packed copy. */
function visitExtent(geometry: Geometry, visit: Visit): void {
  const position = geometry.point[POSITION_ATTRIBUTE];
  if (position && position.storage !== "string") {
    const { data, size } = position;
    const gone = geometry.packed && copyOnlyPoints(geometry);
    for (let point = 0; point < geometry.pointCount; point += 1)
      if (!gone?.[point]) visit(data[point * size]!, data[point * size + 1]!, size > 2 ? data[point * size + 2]! : 0);
  }
  for (const { min, max } of [...(geometry.volumes ?? []).map(volumeBounds), ...packedBoxes(geometry, geometryBounds)])
    for (let corner = 0; corner < 8; corner += 1) {
      const side = (axis: number) => (corner & (1 << axis) ? max : min)[axis] ?? 0;
      visit(side(0), side(1), side(2));
    }
}

/**
 * The camera moved, never turned, so that the scene just fits its frame with
 * `margin` of the frame clear on each side. An orthographic camera gets its
 * width instead of a distance. An empty scene leaves the camera as it is.
 *
 * Under perspective a point at sideways x and depth d is in frame while
 * |x - cx| <= k (d - cd), k being half the frame's width at unit depth. So
 * A = max(x - k d) and B = max(-x - k d) over all points give the closest
 * camera at depth -(A + B) / 2k and sideways (A - B) / 2. The same upwards; the
 * axis that needs the camera further back decides.
 */
export function frameScene(camera: Camera, value: unknown, margin: number): Camera {
  const { eye, forward, right, up } = cameraBasis(camera);
  const flat = camera.projection === "orthographic";
  const share = 1 - 2 * margin;
  const aspect = frameAspect(camera) || 1;
  const wide = flat ? 0 : (share * camera.aperture) / (2 * camera.focal);
  const high = wide / aspect;

  let east = -Infinity;
  let west = -Infinity;
  let north = -Infinity;
  let south = -Infinity;
  let nearest = Infinity;
  let farthest = -Infinity;
  const visit: Visit = (x, y, z) => {
    const along = (axis: Vec3) => axis[0] * x + axis[1] * y + axis[2] * z;
    const across = along(right);
    const rise = along(up);
    const depth = along(forward);
    if (!Number.isFinite(across + rise + depth)) return;
    east = Math.max(east, across - wide * depth);
    west = Math.max(west, -across - wide * depth);
    north = Math.max(north, rise - high * depth);
    south = Math.max(south, -rise - high * depth);
    nearest = Math.min(nearest, depth);
    farthest = Math.max(farthest, depth);
  };
  for (const geometry of asScene(value).geometry) visitExtent(geometry, visit);
  if (nearest === Infinity) return camera;

  // Never so close that the near clip reaches the scene.
  const clear = nearest - camera.near - (farthest - nearest) * 0.01;
  const own = eye[0] * forward[0] + eye[1] * forward[1] + eye[2] * forward[2];
  const depth = Math.min(clear, flat ? own : Math.min(-(east + west) / (2 * wide), -(north + south) / (2 * high)));
  const across = (east - west) / 2;
  const rise = (north - south) / 2;
  const place = (axis: 0 | 1 | 2) => right[axis] * across + up[axis] * rise + forward[axis] * depth;
  const width = Math.max(east + west, (north + south) * aspect) / share;
  return {
    ...camera,
    translate: [place(0), place(1), place(2)],
    ...(flat && width > 0 ? { orthowidth: width } : {}),
  };
}
