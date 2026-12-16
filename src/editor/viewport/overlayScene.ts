import type {
  Vec3Tuple, ViewportBounds, ViewportCamera, ViewportHook, ViewportInputs, ViewportObject, ViewportPrimitive, ViewportRay, ViewportScene,
} from '../../../packages/contracts/src/index.js';
import { detectCameraRig, readCamera, type CameraParam } from './paramCamera';
import { add, cameraFromRig, cross, dot, FLAT_CAMERA, normalize, projector, scale, sub, type Projector } from './projection';

/** A node's hook, run: what the Viewer knows about the picture, with no DOM and no canvas. */
export interface OverlayView {
  readonly scene: ViewportScene;
  readonly camera: ViewportCamera;
  readonly view: Projector;
  readonly aspect: number;
  readonly objects: readonly ViewportObject[];
}

/** What is upstream of the viewed node, asked for only when the hook or its rig needs it. */
export interface HookGraph {
  readonly inputs: () => ViewportInputs;
  readonly params: (nodeId: string) => readonly CameraParam[] | undefined;
  /** The node `rig` named last time, which saves the second call below. */
  readonly cameraNode?: string;
}

/** Call the hook with a node's parameters. Null when it returns nothing; a hook that throws is the caller's to report. Without `graph` it sees no inputs. */
export function evaluateHook(
  hook: ViewportHook, nodeId: string, params: readonly CameraParam[], aspect: number, selected: string | null, graph?: HookGraph,
): OverlayView | null {
  const props = Object.fromEntries(params.map(param => [param.name, param.value]));
  const run = (cameraNode: string | undefined) => {
    const held = (cameraNode !== undefined && cameraNode !== nodeId && graph?.params(cameraNode)) || params;
    const rig = detectCameraRig(held), derived = rig ? cameraFromRig(rig, readCamera(rig, held)) : FLAT_CAMERA;
    const scene = hook({ nodeId, props, camera: derived, aspect, selected, get inputs() { return graph?.inputs() ?? {}; } });
    return { scene, camera: scene?.camera ?? (rig && scene?.rig ? cameraFromRig({ ...rig, ...scene.rig }, readCamera(rig, held)) : derived) };
  };
  let result = run(graph?.cameraNode);
  // The camera is on a node only the hook could name: once more, with that camera.
  if (result.scene && result.scene.rig?.node !== graph?.cameraNode) result = run(result.scene.rig?.node);
  const { scene, camera } = result;
  if (!scene) return null;
  return { scene, camera, view: projector(camera, aspect), aspect, objects: Array.isArray(scene.objects) ? scene.objects : [] };
}

/** The selected object, when the selection is on the node that owns it. */
export const selectedObject = (
  overlay: OverlayView | null, nodeId: string | undefined, selection: { readonly nodeId: string; readonly itemId: string } | null,
): ViewportObject | null => (selection && overlay?.objects.find(object => object.id === selection.itemId && (object.node ?? nodeId) === selection.nodeId)) || null;

export interface Ball { readonly center: Vec3Tuple; readonly radius: number }

const finite = (ball: Ball): Ball | null => ([...ball.center, ball.radius].every(Number.isFinite) && ball.radius >= 0 ? ball : null);

const ballOf = (bounds: ViewportBounds): Ball => ('radius' in bounds ? bounds
  : { center: scale(add(bounds.min, bounds.max), 0.5), radius: Math.hypot(...sub(bounds.max, bounds.min)) / 2 });

/** A sphere round several, through the box that holds them. */
function around(balls: readonly Ball[]): Ball | null {
  if (balls.length < 2) return balls[0] ?? null;
  const edge = (axis: 0 | 1 | 2, sign: 1 | -1) => sign * Math.max(...balls.map(ball => sign * ball.center[axis] + ball.radius));
  const center: Vec3Tuple = [(edge(0, 1) + edge(0, -1)) / 2, (edge(1, 1) + edge(1, -1)) / 2, (edge(2, 1) + edge(2, -1)) / 2];
  return { center, radius: Math.max(...balls.map(ball => Math.hypot(...sub(ball.center, center)) + ball.radius)) };
}

function primitiveBalls(primitive: ViewportPrimitive): Ball[] {
  switch (primitive.kind) {
    case 'line': return primitive.points.map(center => ({ center, radius: 0 }));
    case 'circle': case 'sphere': return [{ center: primitive.center, radius: primitive.radius }];
    case 'point': return [{ center: primitive.at, radius: 0 }];
    default: return [];
  }
}

/** An object's declared bounds, else what its primitives span. */
function objectBall(object: ViewportObject): Ball | null {
  const ball = object.bounds ? ballOf(object.bounds) : around((object.primitives ?? []).flatMap(primitiveBalls));
  return ball && finite(ball);
}

/** What Frame and Centre pivot aim at: the selected object, else the scene's bounds, else every object together. */
export function focusBall(overlay: OverlayView, selected: string | null): Ball | null {
  const picked = overlay.objects.find(object => object.id === selected);
  if (picked) return objectBall(picked) ?? { center: picked.pivot, radius: 0 };
  if (overlay.scene.bounds) return finite(ballOf(overlay.scene.bounds));
  return around(overlay.objects.map(objectBall).filter(ball => ball !== null));
}

/** Distance along a ray to a sphere, or null. Zero from inside it. */
function raySphere(ray: ViewportRay, ball: Ball): number | null {
  const to = sub(ball.center, ray.origin), along = dot(to, ray.direction);
  const inside = ball.radius ** 2 - (dot(to, to) - along * along);
  if (inside < 0) return null;
  const far = along + Math.sqrt(inside);
  return far < 0 ? null : Math.max(0, along - Math.sqrt(inside));
}

function rayBox(ray: ViewportRay, min: Vec3Tuple, max: Vec3Tuple): number | null {
  let near = 0, far = Infinity;
  for (const axis of [0, 1, 2] as const) {
    if (ray.direction[axis] === 0) {
      if (ray.origin[axis] < min[axis] || ray.origin[axis] > max[axis]) return null;
      continue;
    }
    const a = (min[axis] - ray.origin[axis]) / ray.direction[axis], b = (max[axis] - ray.origin[axis]) / ray.direction[axis];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : null;
}

/** The object under an image fraction: the hook's own hit test when it has one, else the nearest bounds. */
export function pickObject(overlay: OverlayView, x: number, y: number): ViewportObject | null {
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const ray = overlay.view.ray(x, y);
  if (overlay.scene.hitTest) {
    const id = overlay.scene.hitTest(ray);
    return overlay.objects.find(object => object.id === id) ?? null;
  }
  let best: ViewportObject | null = null, nearest = Infinity;
  for (const object of overlay.objects) {
    const ball = objectBall(object);
    const at = object.bounds && 'min' in object.bounds ? rayBox(ray, object.bounds.min, object.bounds.max) : ball && raySphere(ray, ball);
    // Inside several at once (distance 0 for each), the first declared wins.
    if (at !== null && at < nearest) { best = object; nearest = at; }
  }
  return best;
}

/** Lines to stroke, in image fractions. */
export interface OverlayStroke {
  readonly segments: ReadonlyArray<readonly [number, number, number, number]>;
  readonly color: string;
  readonly width: number;
  readonly alpha: number;
  readonly dashed: boolean;
}
export interface OverlayMark { readonly at: readonly [number, number]; readonly color: string; readonly size?: number; readonly text?: string }
export interface OverlayDrawing { readonly strokes: OverlayStroke[]; readonly marks: OverlayMark[] }

export interface OverlayParts { readonly wires: boolean; readonly grid: boolean; readonly axes: boolean; readonly selected: string | null }

export const AXIS_COLORS = ['#ff4d4d', '#45cf62', '#4a94ff'] as const;
const OBJECT_COLORS = ['#ff8c1a', '#e542ff', '#19d3c5', '#ffb000', '#8f7bff', '#ff5a8a', '#9be23c', '#3fb6ff'];
const SELECTED = '#fff04d';
const UNIT: readonly Vec3Tuple[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** Behind its own centre: the depth cue, as Houdini fades the far half of a wire sphere. */
const BEHIND = 0.3;

/** Two unit vectors square to a normal. */
export function basis(normal: Vec3Tuple): [Vec3Tuple, Vec3Tuple] {
  const n = normalize(normal), u = normalize(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n));
  return [u, cross(n, u)];
}

export function circlePoints(center: Vec3Tuple, normal: Vec3Tuple, radius: number, steps = 64): Vec3Tuple[] {
  const [u, v] = basis(normal);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = i / steps * 2 * Math.PI;
    return add(center, add(scale(u, Math.cos(angle) * radius), scale(v, Math.sin(angle) * radius)));
  });
}

/** The outline a sphere shows this camera: its tangent circle, nearer and smaller than the equator in perspective. */
export function silhouette(camera: ViewportCamera, view: Projector, ball: Ball): Vec3Tuple[] {
  if (camera.orthoHeight !== undefined) return circlePoints(ball.center, view.forward, ball.radius);
  const to = sub(ball.center, camera.position), distance = Math.hypot(...to);
  if (distance <= ball.radius) return [];
  const k = (ball.radius / distance) ** 2;
  return circlePoints(sub(ball.center, scale(to, k)), to, ball.radius * Math.sqrt(1 - k));
}

/** Everything the overlay draws for a view. Pure, so alignment is testable without a canvas. */
export function drawOverlay(overlay: OverlayView, parts: OverlayParts): OverlayDrawing {
  const { scene, camera, view } = overlay;
  const strokes: OverlayStroke[] = [], marks: OverlayMark[] = [];
  const stroke = (points: readonly Vec3Tuple[], style: { color: string; width: number; dashed?: boolean; alpha?: number }, center?: Vec3Tuple) => {
    const front: [number, number, number, number][] = [], back: typeof front = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!, segment = view.segment(a, b);
      if (!segment) continue;
      const middle = scale(add(a, b), 0.5);
      const toward = camera.orthoHeight !== undefined ? view.forward : sub(middle, camera.position);
      (center && dot(sub(middle, center), toward) > 1e-9 ? back : front).push([...segment]);
    }
    const base = { color: style.color, width: style.width, dashed: style.dashed ?? false }, alpha = style.alpha ?? 1;
    if (back.length) strokes.push({ ...base, segments: back, alpha: alpha * BEHIND });
    if (front.length) strokes.push({ ...base, segments: front, alpha });
  };
  const draw = (primitive: ViewportPrimitive, color: string, extra: number) => {
    if (primitive.kind === 'point' || primitive.kind === 'label') {
      const at = view.project(primitive.at);
      if (at) marks.push({ at, color: primitive.color ?? color, ...(primitive.kind === 'point' ? { size: (primitive.size ?? 5) + extra } : { text: primitive.text }) });
      return;
    }
    const style = { color: primitive.color ?? color, width: (primitive.width ?? 1.25) + extra, dashed: primitive.dashed };
    if (primitive.kind === 'line') stroke(primitive.closed && primitive.points.length ? [...primitive.points, primitive.points[0]!] : primitive.points, style);
    else if (primitive.kind === 'circle') stroke(circlePoints(primitive.center, primitive.normal, primitive.radius), style, primitive.center);
    else {
      for (const normal of UNIT) stroke(circlePoints(primitive.center, normal, primitive.radius), { ...style, alpha: 0.7 }, primitive.center);
      stroke(silhouette(camera, view, primitive), style);
    }
  };

  if (parts.grid && scene.grid) {
    const { size = 4, step = 0.5, plane = camera.orthoHeight !== undefined && !camera.up && camera.position[0] === 0 && camera.position[1] === 0 ? 'xy' : 'xz' } = scene.grid;
    const [u, v] = plane === 'xy' ? [UNIT[0]!, UNIT[1]!] : plane === 'yz' ? [UNIT[1]!, UNIT[2]!] : [UNIT[0]!, UNIT[2]!];
    // A grid is a guide, not a fill: past 200 lines a side it is noise and cost.
    const half = size / 2, count = step > 0 && size > 0 ? Math.min(100, Math.floor(half / step + 1e-6)) : 0;
    for (let i = -count; i <= count; i++) {
      const at = i * step, alpha = i === 0 ? 0.5 : 0.22;
      for (const [along, across] of [[u, v], [v, u]] as const) {
        stroke([add(scale(along, -half), scale(across, at)), add(scale(along, half), scale(across, at))], { color: '#9aa4b2', width: 1, alpha });
      }
    }
  }
  if (parts.axes && scene.axes) {
    const length = scene.axes.length ?? 1;
    UNIT.forEach((axis, i) => {
      stroke([[0, 0, 0], scale(axis, length)], { color: AXIS_COLORS[i]!, width: 1.75 });
      const at = view.project(scale(axis, length * 1.06));
      if (at) marks.push({ at, color: AXIS_COLORS[i]!, text: 'XYZ'[i]! });
    });
  }
  if (parts.wires) scene.guides?.forEach(primitive => draw(primitive, '#c9d1dc', 0));
  overlay.objects.forEach((object, i) => {
    const picked = object.id === parts.selected;
    // The selected object keeps its wires in every mode: it is what the handles and keys act on.
    if (!parts.wires && !picked) return;
    const color = object.color ?? OBJECT_COLORS[i % OBJECT_COLORS.length]!;
    object.primitives?.forEach(primitive => draw(primitive, picked ? SELECTED : color, picked ? 0.5 : 0));
    const at = view.project(object.pivot);
    if (!at) return;
    if (picked) marks.push({ at, color: SELECTED, size: 6 });
    if (object.label) marks.push({ at, color: picked ? SELECTED : color, text: object.label });
  });
  return { strokes, marks };
}
