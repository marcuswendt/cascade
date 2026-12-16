import type { Vec3Tuple, ViewportCamera, ViewportRay } from '../../../packages/contracts/src/index.js';
import { isOrbiting, type CameraRig, type CameraValues } from './paramCamera';

/**
 * World to picture and back, for the camera a node's parameters describe.
 *
 * Picture coordinates are fractions of the image, (0, 0) top left, so one
 * projection fits the preview at any size: the caller scales by the image's
 * rectangle on screen.
 */
export const add = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3Tuple, k: number): Vec3Tuple => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3Tuple, b: Vec3Tuple): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const normalize = (a: Vec3Tuple): Vec3Tuple => scale(a, 1 / (Math.hypot(...a) || 1));

const RAD = Math.PI / 180;
const NEAR = 1e-3;

/** A node with no camera: the picture is 2 units tall, centred on the origin, y up. */
export const FLAT_CAMERA: ViewportCamera = { position: [0, 0, 10], target: [0, 0, 0], orthoHeight: 2 };

/** The camera the rig's props mean: a turntable about the origin, with the pan as a frame shift. */
export function cameraFromRig(rig: CameraRig, values: CameraValues): ViewportCamera {
  const read = (role: keyof CameraValues, fallback: number) => (typeof values[role] === 'number' ? values[role] as number : fallback);
  const zoom = Math.max(1e-4, read('zoom', 1));
  const pan = [read('panX', 0), read('panY', 0)] as const;
  if (!isOrbiting(rig, values)) return { ...FLAT_CAMERA, zoom, shift: [pan[0] * zoom, pan[1] * zoom] };
  const yaw = read('yaw', 0) * RAD, pitch = read('pitch', 0) * RAD;
  const distance = read('distance', 4), fov = read('fov', 40);
  // The same half span panChanges moves by, so a pan keeps the point under the cursor.
  const perUnit = zoom / (rig.roles.distance ? distance * Math.tan(fov * RAD / 2) : 1);
  return {
    position: [distance * Math.sin(yaw) * Math.cos(pitch), distance * Math.sin(pitch), distance * Math.cos(yaw) * Math.cos(pitch)],
    target: [0, 0, 0],
    ...(rig.roles.distance ? { fov } : { orthoHeight: 2 }),
    zoom,
    shift: [pan[0] * perUnit, pan[1] * perUnit],
  };
}

export interface Projector {
  readonly right: Vec3Tuple;
  readonly up: Vec3Tuple;
  readonly forward: Vec3Tuple;
  /** Distance along the view axis; nothing nearer than `near` is drawn in perspective. */
  depth(point: Vec3Tuple): number;
  /** Image fractions, or null behind the eye. */
  project(point: Vec3Tuple): readonly [number, number] | null;
  /** The visible part of a segment as image fractions, cut at the near plane. */
  segment(a: Vec3Tuple, b: Vec3Tuple): readonly [number, number, number, number] | null;
  /** The world ray through an image fraction. */
  ray(x: number, y: number): ViewportRay;
}

export function projector(camera: ViewportCamera, aspect: number): Projector {
  const forward = normalize(sub(camera.target, camera.position));
  const hint = camera.up ?? [0, 1, 0];
  const side = cross(forward, hint);
  const right = normalize(Math.hypot(...side) > 1e-6 ? side : cross(forward, [0, 0, forward[1] > 0 ? 1 : -1]));
  const up = cross(right, forward);
  const ortho = camera.orthoHeight !== undefined;
  const zoom = camera.zoom ?? 1;
  const gain = zoom / (ortho ? camera.orthoHeight! / 2 : Math.tan((camera.fov ?? 40) * RAD / 2));
  const [sx, sy] = camera.shift ?? [0, 0];
  const depth = (point: Vec3Tuple) => dot(sub(point, camera.position), forward);
  const project = (point: Vec3Tuple): readonly [number, number] | null => {
    const z = depth(point);
    if (!ortho && z < NEAR * 0.999) return null;
    const d = sub(point, camera.position), k = ortho ? gain : gain / z;
    return [0.5 + (dot(d, right) * k - sx) / (2 * aspect), 0.5 - (dot(d, up) * k - sy) / 2];
  };
  return {
    right, up, forward, depth, project,
    segment(a, b) {
      const za = depth(a), zb = depth(b);
      if (!ortho && za < NEAR && zb < NEAR) return null;
      const cut = (from: Vec3Tuple, to: Vec3Tuple, zf: number, zt: number) =>
        ortho || zf >= NEAR ? from : add(from, scale(sub(to, from), (NEAR - zf) / (zt - zf)));
      const p = project(cut(a, b, za, zb)), q = project(cut(b, a, zb, za));
      return p && q ? [p[0], p[1], q[0], q[1]] : null;
    },
    ray(x, y) {
      const u = ((x - 0.5) * 2 * aspect + sx) / gain, v = ((0.5 - y) * 2 + sy) / gain;
      const offset = add(scale(right, u), scale(up, v));
      return ortho
        ? { origin: add(camera.position, offset), direction: forward }
        : { origin: camera.position, direction: normalize(add(forward, offset)) };
    },
  };
}
