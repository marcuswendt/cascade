import type { Vec3Tuple, ViewportHandle, ViewportObject, ViewportWrites } from '../../../packages/contracts/src/index.js';
import { AXIS_COLORS, basis, circlePoints } from './overlayScene';
import { add, cross, dot, normalize, scale, sub, type Projector } from './projection';

/**
 * Move, rotate and scale handles for an object a viewport hook describes.
 *
 * Geometry and drag arithmetic only: pixels in, parameter writes out. Every
 * write is worked out from the values at the press, never from the last move,
 * so a drag that returns to where it began leaves the parameters as they were.
 */
export type HandleTool = 'move' | 'rotate' | 'scale' | 'off';
type Axis = 0 | 1 | 2;
const AXES: readonly Axis[] = [0, 1, 2];
const RAD = Math.PI / 180;

export interface HandleParam { readonly name: string; readonly value: unknown }
/** `node` is left out for the viewed node. */
export interface HandleWrite { readonly node?: string; readonly name: string; readonly value: unknown }

/** What a hook's `write` or `frame` gave, as writes; `node` is where those that name none go. */
export const writesOf = (writes: ViewportWrites | readonly HandleWrite[], node?: string): HandleWrite[] =>
  (Array.isArray(writes) ? writes as readonly HandleWrite[] : Object.entries(writes).map(([name, value]): HandleWrite => ({ name, value })))
    .map(write => (write.node === undefined && node !== undefined ? { ...write, node } : write));

/** Where the picture is: its projector and its size on screen. Pixels below are relative to its top left. */
export interface HandleView { readonly view: Projector; readonly width: number; readonly height: number }

/** One grabbable piece, as a polyline in pixels. `axis` null is the centre: move in the view plane, or scale evenly. */
export interface HandlePart { readonly axis: Axis | null; readonly points: ReadonlyArray<readonly [number, number]>; readonly color: string }

/** World length per screen pixel at a point, so handles keep their size at any distance. */
function worldPerPixel({ view, height }: HandleView, at: Vec3Tuple): number {
  const a = view.project(at), b = view.project(add(at, scale(view.up, 1e-3)));
  const pixels = a && b ? Math.abs(a[1] - b[1]) * height : 0;
  return pixels > 0 ? 1e-3 / pixels : 0;
}

function turn(v: Vec3Tuple, axis: Axis, degrees: number): Vec3Tuple {
  const c = Math.cos(degrees * RAD), s = Math.sin(degrees * RAD), [x, y, z] = v;
  return axis === 0 ? [x, y * c - z * s, y * s + z * c] : axis === 1 ? [x * c + z * s, y, z * c - x * s] : [x * c - y * s, x * s + y * c, z];
}

const UNIT: readonly Vec3Tuple[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** Directions the three handles of a tool point in. */
function directions(object: ViewportObject, tool: HandleTool): readonly Vec3Tuple[] {
  const [rx, ry, rz] = handleOf(object, tool)?.rotation ?? object.rotation ?? [0, 0, 0];
  // Rotation is x then y then z, so each angle turns about an axis the later ones have carried: one ring, one value.
  if (tool === 'rotate') return [turn(turn(UNIT[0]!, 1, ry), 2, rz), turn(UNIT[1]!, 2, rz), UNIT[2]!];
  if (tool === 'scale') return UNIT.map(axis => turn(turn(turn(axis, 0, rx), 1, ry), 2, rz));
  return UNIT;
}

const handleOf = (object: ViewportObject, tool: HandleTool): ViewportHandle | undefined => (tool === 'off' ? undefined : object.handles?.[tool]);

/** The node a tool's handle reads and writes, or undefined for the viewed one. */
export const handleNode = (object: ViewportObject, tool: HandleTool): string | undefined => handleOf(object, tool)?.node ?? object.node;

/** The tools an object declares handles for. */
export const toolsOf = (object: ViewportObject | null | undefined): HandleTool[] =>
  (['move', 'rotate', 'scale'] as const).filter(tool => object?.handles?.[tool]);

const px = (frame: HandleView, at: Vec3Tuple): readonly [number, number] | null => {
  const p = frame.view.project(at);
  return p && [p[0] * frame.width, p[1] * frame.height];
};

/** The pieces to draw and grab for the selected object, or none when its tool has no handle or it is behind the eye. */
export function handleParts(object: ViewportObject, tool: HandleTool, frame: HandleView, params: readonly HandleParam[]): HandlePart[] {
  const handle = handleOf(object, tool), center = px(frame, object.pivot), unit = worldPerPixel(frame, object.pivot);
  if (!handle || !center || unit === 0) return [];
  const slots = handle.write ? null : readTarget(params, handle);
  if (!slots && !handle.write) return [];
  const writable = (axis: Axis) => !slots || !handle.target ? true : typeof handle.target === 'string' ? !(typeof slots.whole === 'number' || (tool === 'scale' && slots.whole === undefined)) : handle.target[axis] !== null;
  const parts: HandlePart[] = [];
  directions(object, tool).forEach((direction, i) => {
    const axis = i as Axis;
    if (!writable(axis)) return;
    if (tool === 'rotate') {
      const ring = circlePoints(object.pivot, direction, 70 * unit, 48).map(point => px(frame, point));
      if (ring.every(point => point !== null)) parts.push({ axis, color: AXIS_COLORS[axis], points: ring });
      return;
    }
    const tip = px(frame, add(object.pivot, scale(direction, 78 * unit)));
    // Pointing at the eye there is nothing to grab, and a pixel would be a mile.
    if (tip && Math.hypot(tip[0] - center[0], tip[1] - center[1]) > 14) parts.push({ axis, color: AXIS_COLORS[axis], points: [center, tip] });
  });
  if (tool === 'move' ? AXES.some(writable) : tool === 'scale') parts.push({ axis: null, color: '#ffffff', points: [center] });
  return parts;
}

function toSegment(x: number, y: number, a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0;
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
}

/** The piece under a pixel. The centre wins over the axes that start in it. */
export function hitHandle(parts: readonly HandlePart[], x: number, y: number): HandlePart | null {
  const middle = parts.find(part => part.axis === null);
  if (middle && Math.hypot(x - middle.points[0]![0], y - middle.points[0]![1]) <= 9) return middle;
  let best: HandlePart | null = null, nearest = 7;
  for (const part of parts) {
    for (let i = 1; i < part.points.length; i++) {
      const distance = toSegment(x, y, part.points[i - 1]!, part.points[i]!);
      if (distance <= nearest) { best = part; nearest = distance; }
    }
  }
  return best;
}

const walk = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((at, key) => (typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined), value);

/** A copy of `value` with one path replaced; missing levels become objects. */
function put(value: unknown, path: readonly string[], next: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return next;
  const copy = (Array.isArray(value) ? [...value] : { ...(value as object | undefined) }) as Record<string, unknown>;
  copy[key] = put(copy[key], rest, next);
  return copy;
}

interface TargetValues {
  /** The value of a single-entry target. */
  readonly whole: unknown;
  readonly axis: (axis: Axis) => unknown;
  readonly write: (entries: ReadonlyArray<readonly [string, unknown]>) => HandleWrite[];
}

/** Read and write a handle's target: plain props, or paths in one item of a JSON list. Null when that is not there. */
function readTarget(params: readonly HandleParam[], { target, ...handle }: ViewportHandle): TargetValues | null {
  if (target === undefined) return null;
  const param = (name: string) => params.find(candidate => candidate.name === name);
  const names = typeof target === 'string' ? [target] : target;
  let read = (name: string): unknown => param(name)?.value;
  let write: TargetValues['write'] = entries => entries.map(([name, value]) => ({ name, value }));
  if (handle.list !== undefined) {
    const list = handle.list, stored = param(list)?.value;
    let items: unknown = stored;
    if (typeof stored === 'string') { try { items = JSON.parse(stored); } catch { return null; } }
    const index = Array.isArray(items) ? items.findIndex(item => String(walk(item, [handle.idKey ?? 'id'])) === handle.item) : -1;
    if (index < 0) return null;
    const all = items as unknown[];
    read = name => walk(all[index], name.split('.'));
    write = (entries) => {
      const item = entries.reduce<unknown>((at, [name, value]) => put(at, name.split('.'), value), all[index]);
      const next = all.map((old, i) => (i === index ? item : old));
      // Text stays text, and text someone laid out over lines stays laid out.
      return [{ name: list, value: typeof stored === 'string' ? JSON.stringify(next, null, stored.includes('\n') ? 2 : undefined) : next }];
    };
  } else if (names.some(name => name !== null && !param(name))) return null;
  return {
    whole: typeof target === 'string' ? read(target) : undefined,
    axis: axis => { const name = typeof target === 'string' ? null : target[axis]; return name === null ? undefined : read(name); },
    write,
  };
}

const tidy = (value: number, handle: ViewportHandle) =>
  Math.round(Math.max(handle.min ?? -Infinity, Math.min(handle.max ?? Infinity, value)) * 1e4) / 1e4;

/** Distance along a line from `at` in unit `axis`, at its nearest to a ray. */
function alongAxis(view: Projector, x: number, y: number, at: Vec3Tuple, axis: Vec3Tuple): number {
  const ray = view.ray(x, y), to = sub(at, ray.origin), b = dot(axis, ray.direction);
  return (b * dot(ray.direction, to) - dot(axis, to)) / Math.max(1e-6, 1 - b * b);
}

function onPlane(view: Projector, x: number, y: number, at: Vec3Tuple, normal: Vec3Tuple): Vec3Tuple {
  const ray = view.ray(x, y), facing = dot(ray.direction, normal);
  const t = Math.abs(facing) < 1e-6 ? 0 : dot(sub(at, ray.origin), normal) / facing;
  return add(ray.origin, scale(ray.direction, t));
}

/** The angle a pointer has turned about a ring, in degrees. Unwrapped, so several turns add up. */
function ringTurn(frame: HandleView, center: Vec3Tuple, normal: Vec3Tuple, startX: number, startY: number): (x: number, y: number) => number {
  const { view, width, height } = frame;
  const eyeward = view.ray(...(view.project(center) ?? [0.5, 0.5])).direction;
  if (Math.abs(dot(eyeward, normal)) > 0.15) {
    const [u, v] = basis(normal);
    const angle = (x: number, y: number) => { const p = sub(onPlane(view, x / width, y / height, center, normal), center); return Math.atan2(dot(p, v), dot(p, u)); };
    let last = angle(startX, startY), total = 0;
    return (x, y) => {
      const next = angle(x, y);
      total += Math.atan2(Math.sin(next - last), Math.cos(next - last));
      last = next;
      return total / RAD;
    };
  }
  // Edge on, the ring is a line: follow its near side along the screen.
  const radius = 70 * worldPerPixel(frame, center), near = normalize(sub(scale(normal, dot(eyeward, normal)), eyeward));
  const a = px(frame, add(center, scale(near, radius))), b = px(frame, add(center, add(scale(near, radius), scale(cross(normal, near), radius * 0.01))));
  const tx = a && b ? (b[0] - a[0]) * 100 : 0, ty = a && b ? (b[1] - a[1]) * 100 : 0, length = tx * tx + ty * ty;
  return (x, y) => (length > 1 ? ((x - startX) * tx + (y - startY) * ty) / length / RAD : 0);
}

export interface HandleDragStart {
  readonly object: ViewportObject;
  readonly tool: HandleTool;
  readonly part: HandlePart;
  readonly frame: HandleView;
  readonly params: readonly HandleParam[];
  readonly x: number;
  readonly y: number;
}

/** Start a drag. `params` are those of the handle's node. The result maps a pointer position to what the parameters should now be. */
export function beginHandleDrag({ object, tool, part, frame, params, x: x0, y: y0 }: HandleDragStart): ((x: number, y: number) => HandleWrite[]) | null {
  const handle = handleOf(object, tool), target = handle && readTarget(params, handle);
  if (!handle || (!target && !handle.write) || !frame.width || !frame.height) return null;
  const { view, width, height } = frame, pivot = object.pivot, axis = part.axis;
  const direction = axis === null ? null : directions(object, tool)[axis]!;
  const unit = (i: Axis) => (typeof handle.unit === 'number' ? handle.unit : handle.unit?.[i]) || 1;
  const fallback = (i: Axis) => (tool === 'move' ? pivot[i] / unit(i) : tool === 'rotate' ? (object.rotation?.[i] ?? 0) / unit(i) : object.scale?.[i] ?? 1);
  const number = (value: unknown, i: Axis) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback(i));

  /** What each axis becomes, given where it started. Axes the piece does not drive are left out. */
  let change: (x: number, y: number) => (start: number, i: Axis) => number;
  if (tool === 'move') {
    const from = direction ? alongAxis(view, x0 / width, y0 / height, pivot, direction) : 0;
    const grabbed = onPlane(view, x0 / width, y0 / height, pivot, view.forward);
    change = (x, y) => {
      const delta = direction ? scale(direction, alongAxis(view, x / width, y / height, pivot, direction) - from)
        : sub(onPlane(view, x / width, y / height, pivot, view.forward), grabbed);
      return (start, i) => start + delta[i] / unit(i);
    };
  } else if (tool === 'rotate') {
    if (!direction) return null;
    const turned = ringTurn(frame, pivot, direction, x0, y0);
    change = (x, y) => { const degrees = turned(x, y); return (start, i) => start + degrees / unit(i); };
  } else {
    const from = direction ? alongAxis(view, x0 / width, y0 / height, pivot, direction) : 0;
    change = (x, y) => {
      const factor = direction ? (Math.abs(from) < 1e-9 ? 1 : alongAxis(view, x / width, y / height, pivot, direction) / from) : 1 + (x - x0 + y0 - y) / 100;
      return start => start * Math.max(0.01, factor);
    };
  }

  const written = (x: number, y: number): ViewportWrites | HandleWrite[] => {
    const next = change(x, y), drives = (i: Axis) => axis === null || axis === i;
    if (handle.write) {
      const [a, b, c] = AXES.map(i => (drives(i) ? tidy(next(fallback(i), i), handle) : fallback(i)));
      return handle.write([a!, b!, c!]);
    }
    if (!target || !handle.target) return [];
    if (typeof handle.target !== 'string') {
      const names = handle.target;
      return target.write(AXES.flatMap(i => (names[i] !== null && drives(i) ? [[names[i], tidy(next(number(target.axis(i), i), i), handle)] as const] : [])));
    }
    const whole = target.whole;
    if (tool === 'scale' && !Array.isArray(whole)) return target.write([[handle.target, tidy(next(number(whole, 0), 0), handle)]]);
    const start = AXES.map(i => number(Array.isArray(whole) ? whole[i] : undefined, i));
    return target.write([[handle.target, AXES.map(i => (drives(i) ? tidy(next(start[i]!, i), handle) : start[i]!))]]);
  };
  const node = handleNode(object, tool);
  return (x, y) => writesOf(written(x, y), node);
}
