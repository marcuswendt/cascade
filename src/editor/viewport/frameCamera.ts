import type { Vec3Tuple } from '../../../packages/contracts/src/index.js';
import type { Ball } from './overlayScene';
import { isOrbiting, type CameraChange, type CameraRig, type CameraRole, type CameraValues } from './paramCamera';
import { cameraFromRig, dot, projector, sub } from './projection';

/**
 * Framing and an orbit pivot for a camera that can only turn about the origin.
 *
 * The rig has no target to move, so both work through the pan: Frame centres an
 * object by shifting the picture, and a pivot is held by shifting it again after
 * every turn, which on screen is an orbit about that point.
 */
const MARGIN = 0.85;

const round = (value: number) => Math.round(value * 1e4) / 1e4;

const withChanges = (rig: CameraRig, values: CameraValues, changes: readonly CameraChange[]): CameraValues => ({
  ...values,
  ...Object.fromEntries(changes.flatMap((change) => {
    const role = (Object.keys(rig.roles) as CameraRole[]).find(candidate => rig.roles[candidate] === change.name);
    return role ? [[role, change.value]] : [];
  })),
});

/** Where a point sits in the picture, in half heights from its centre, x right and y up. Null behind the eye. */
export function screenPlace(rig: CameraRig, values: CameraValues, point: Vec3Tuple): readonly [number, number] | null {
  const at = projector(cameraFromRig(rig, values), 1).project(point);
  return at && [(at[0] - 0.5) * 2, (0.5 - at[1]) * 2];
}

/** Pan writes that put a point at a place in the picture. */
function panTo(rig: CameraRig, values: CameraValues, point: Vec3Tuple, place: readonly [number, number]): CameraChange[] {
  if (!rig.roles.panX || !rig.roles.panY) return [];
  const raw = screenPlace(rig, { ...values, panX: 0, panY: 0 }, point);
  const perUnit = cameraFromRig(rig, { ...values, panX: 1, panY: 1 }).shift![0];
  if (!raw) return [];
  return [
    { name: rig.roles.panX, value: round((raw[0] - place[0]) / perUnit) },
    { name: rig.roles.panY, value: round((raw[1] - place[1]) / perUnit) },
  ];
}

/** Centre a point without turning or moving in. */
export const centerChanges = (rig: CameraRig, values: CameraValues, point: Vec3Tuple): CameraChange[] => panTo(rig, values, point, [0, 0]);

/** A turn or dolly, with the pan corrected so the pivot stays where it was in the picture. */
export function holdPivot(rig: CameraRig, values: CameraValues, changes: readonly CameraChange[], pivot: Vec3Tuple | null): CameraChange[] {
  const place = pivot && changes.length ? screenPlace(rig, values, pivot) : null;
  if (!pivot || !place) return [...changes];
  const pan = panTo(rig, withChanges(rig, values, changes), pivot, place);
  const names = new Set(pan.map(change => change.name));
  return [...changes.filter(change => !names.has(change.name)), ...pan];
}

/** How far a ball reaches from its centre in the picture, against the nearer pair of edges: 1 touches them. */
function reach(rig: CameraRig, values: CameraValues, ball: Ball, aspect: number): number {
  const camera = cameraFromRig(rig, values), view = projector(camera, 1);
  const zoom = camera.zoom ?? 1;
  if (camera.orthoHeight !== undefined) return ball.radius * zoom / (camera.orthoHeight / 2) / Math.min(1, aspect);
  const gain = zoom / Math.tan((camera.fov ?? 40) * Math.PI / 360), depth = view.depth(ball.center), to = sub(ball.center, camera.position);
  const along = (side: number) => {
    const length = Math.hypot(side, depth);
    if (depth <= 0 || length <= ball.radius) return Infinity;
    const angle = Math.atan2(side, depth), spread = Math.asin(ball.radius / length);
    if (Math.abs(angle) + spread >= Math.PI / 2) return Infinity;
    return Math.max(Math.tan(angle + spread) - side / depth, side / depth - Math.tan(angle - spread)) * gain;
  };
  return Math.max(along(dot(to, view.right)) / aspect, along(dot(to, view.up)));
}

/** Fill the picture with a ball and centre it, keeping the angle and lens. A point (radius 0) is only centred. */
export function frameChanges(rig: CameraRig, values: CameraValues, ball: Ball, aspect: number): CameraChange[] {
  const fit: CameraChange[] = [];
  if (ball.radius > 0) {
    if (rig.roles.distance && isOrbiting(rig, values)) {
      let near = 1e-3, far = 1e6;
      for (let i = 0; i < 64; i++) {
        const middle = Math.sqrt(near * far);
        if (reach(rig, { ...values, distance: middle }, ball, aspect) > MARGIN) near = middle;
        else far = middle;
      }
      fit.push({ name: rig.roles.distance, value: round(far) });
    } else if (rig.roles.zoom) {
      fit.push({ name: rig.roles.zoom, value: round(MARGIN * Math.min(1, aspect) * (rig.orthoHeight ?? 2) / 2 / ball.radius) });
    }
  }
  return [...fit, ...centerChanges(rig, withChanges(rig, values, fit), ball.center)];
}
