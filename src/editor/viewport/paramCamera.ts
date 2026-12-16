import type { ViewportRig } from '../../../packages/contracts/src/index.js';
import { STANDARD_VIEWS, type StandardView } from './viewCamera';

/**
 * A camera that lives in a node's parameters.
 *
 * A node that renders its own picture (a ray-marcher, a shader) has no scene for
 * SceneViewport to orbit; its camera is props like `yaw`, `pitch`, `camDist`.
 * The Viewer finds those by name, nothing node-specific, and turns a drag into
 * parameter writes, so the camera is graph state: undoable, saved with the
 * graph, and the same in Studio and Editor mode because both read one store.
 */
export type CameraRole = 'yaw' | 'pitch' | 'distance' | 'panX' | 'panY' | 'fov' | 'zoom' | 'mode';

/** Names compared case-insensitively and exactly, so `sunElevation` never reads as a camera. */
const ROLE_NAMES: Record<CameraRole, readonly string[]> = {
  yaw: ['yaw', 'camyaw', 'camerayaw', 'orbityaw', 'azimuth'],
  pitch: ['pitch', 'campitch', 'camerapitch', 'orbitpitch', 'elevation'],
  distance: ['camdist', 'camdistance', 'cameradistance', 'orbitdistance', 'distance'],
  panX: ['offsetx', 'panx', 'campanx', 'targetx'],
  panY: ['offsety', 'pany', 'campany', 'targety'],
  fov: ['fov', 'camerafov'],
  zoom: ['zoom', 'camerazoom'],
  mode: ['camera', 'cameramode', 'projection'],
};

const ORBIT_CHOICE = /orbit|persp|free/i;

/** Whether a prop name is one a camera role reads: what a handed-over session may write. */
export const isCameraPropName = (name: string): boolean => Object.values(ROLE_NAMES).some((names) => names.includes(name.toLowerCase()));

export interface CameraParam {
  readonly name: string;
  readonly value: unknown;
  readonly defaultValue?: unknown;
  readonly options?: { readonly choices?: ReadonlyArray<{ readonly value: unknown }> };
}

export interface CameraRig extends ViewportRig {
  readonly roles: Partial<Record<CameraRole, string>>;
  /** The `mode` choice that means a free perspective orbit, when there is a mode. */
  readonly orbitValue?: string;
}

export interface CameraChange {
  readonly name: string;
  readonly value: number | string;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A rig needs numeric yaw and pitch together; one alone (audio pitch) is not a camera. `measures` is what the node's viewport hook says its props measure. */
export function detectCameraRig(params: readonly CameraParam[], measures?: ViewportRig): CameraRig | null {
  const roles: Partial<Record<CameraRole, string>> = {};
  let orbitValue: string | undefined;
  for (const role of Object.keys(ROLE_NAMES) as CameraRole[]) {
    const found = params.find((p) => ROLE_NAMES[role].includes(p.name.toLowerCase())
      && (role === 'mode' ? typeof p.value === 'string' : isNumber(p.value)));
    if (!found) continue;
    if (role === 'mode') {
      const choice = found.options?.choices?.map((c) => String(c.value)).find((v) => ORBIT_CHOICE.test(v));
      if (!choice) continue;
      orbitValue = choice;
    }
    roles[role] = found.name;
  }
  if (!roles.yaw || !roles.pitch) return null;
  return { ...measures, roles, ...(orbitValue ? { orbitValue } : {}) };
}

export type CameraValues = Partial<Record<CameraRole, number | string>>;

export function readCamera(rig: CameraRig, params: readonly CameraParam[]): CameraValues {
  const values: CameraValues = {};
  for (const [role, name] of Object.entries(rig.roles) as [CameraRole, string][]) {
    const value = params.find((p) => p.name === name)?.value;
    if (isNumber(value) || typeof value === 'string') values[role] = value;
  }
  return values;
}

const num = (values: CameraValues, role: CameraRole, fallback: number): number => {
  const value = values[role];
  return isNumber(value) ? value : fallback;
};

/** Whether the node is drawing its perspective orbit (always, when it has no mode). */
export function isOrbiting(rig: CameraRig, values: CameraValues): boolean {
  return !rig.roles.mode || values.mode === rig.orbitValue;
}

function enterOrbit(rig: CameraRig, values: CameraValues): CameraChange[] {
  return rig.roles.mode && rig.orbitValue && !isOrbiting(rig, values)
    ? [{ name: rig.roles.mode, value: rig.orbitValue }]
    : [];
}

/** Turntable orbit, the rate and pole clamp of viewCamera's tumble. */
export function orbitChanges(rig: CameraRig, values: CameraValues, dx: number, dy: number): CameraChange[] {
  const yaw = num(values, 'yaw', 0) - dx * 0.4;
  const pitch = Math.max(-89.9, Math.min(89.9, num(values, 'pitch', 0) + dy * 0.4));
  return [
    ...enterOrbit(rig, values),
    { name: rig.roles.yaw!, value: round(yaw) },
    { name: rig.roles.pitch!, value: round(pitch) },
  ];
}

/** Pan units across the picture's height, so a pan keeps the content under the cursor. */
export function viewSpan(rig: CameraRig, values: CameraValues): number {
  const zoom = Math.max(1e-4, num(values, 'zoom', 1));
  if (rig.panHeight) return rig.panHeight / zoom;
  if (isOrbiting(rig, values) && rig.roles.distance) {
    const fov = num(values, 'fov', 40) * Math.PI / 180;
    return (2 * num(values, 'distance', 4) * Math.tan(fov / 2)) / zoom;
  }
  return (rig.orthoHeight ?? 2) / zoom;
}

/** Drag right moves the picture right: the frame offset goes the other way. */
export function panChanges(
  rig: CameraRig, values: CameraValues, dx: number, dy: number, viewHeight: number,
): CameraChange[] {
  if (!rig.roles.panX || !rig.roles.panY || viewHeight <= 0) return [];
  const perPixel = viewSpan(rig, values) / viewHeight;
  return [
    { name: rig.roles.panX, value: round(num(values, 'panX', 0) - dx * perPixel) },
    { name: rig.roles.panY, value: round(num(values, 'panY', 0) + dy * perPixel) },
  ];
}

/** Positive notches move in. Distance when orbiting, else zoom, else distance anyway. */
export function dollyChanges(rig: CameraRig, values: CameraValues, notches: number): CameraChange[] {
  const factor = Math.pow(1.1, notches);
  const useDistance = rig.roles.distance && (isOrbiting(rig, values) || !rig.roles.zoom);
  if (useDistance) {
    const distance = Math.max(1e-3, Math.min(1e6, num(values, 'distance', 4) / factor));
    return [{ name: rig.roles.distance!, value: round(distance) }];
  }
  if (rig.roles.zoom) {
    const zoom = Math.max(1e-3, Math.min(1e6, num(values, 'zoom', 1) * factor));
    return [{ name: rig.roles.zoom, value: round(zoom) }];
  }
  return [];
}

export type ViewPreset = StandardView | 'home';
export const VIEW_PRESETS: readonly ViewPreset[] = ['home', 'front', 'perspective', 'top', 'side'];

/** `home` puts every camera prop back to its default; the rest set the angles and orbit. */
export function viewPresetChanges(
  rig: CameraRig, params: readonly CameraParam[], values: CameraValues, which: ViewPreset,
): CameraChange[] {
  if (which === 'home') {
    return Object.values(rig.roles).flatMap((name) => {
      const value = params.find((p) => p.name === name)?.defaultValue;
      return isNumber(value) || typeof value === 'string' ? [{ name: name!, value }] : [];
    });
  }
  const angles = STANDARD_VIEWS[which];
  return [
    ...enterOrbit(rig, values),
    { name: rig.roles.yaw!, value: angles.yaw },
    { name: rig.roles.pitch!, value: angles.pitch },
  ];
}

/** A bookmark is the camera props by name, so recalling one is plain writes. */
export type CameraSnapshot = Record<string, number | string>;

export function snapshotCamera(rig: CameraRig, values: CameraValues): CameraSnapshot {
  const snapshot: CameraSnapshot = {};
  for (const [role, name] of Object.entries(rig.roles) as [CameraRole, string][]) {
    const value = values[role];
    if (value !== undefined) snapshot[name] = value;
  }
  return snapshot;
}

export function snapshotChanges(rig: CameraRig, snapshot: CameraSnapshot): CameraChange[] {
  const names = new Set(Object.values(rig.roles));
  return Object.entries(snapshot)
    .filter(([name, value]) => names.has(name) && (isNumber(value) || typeof value === 'string'))
    .map(([name, value]) => ({ name, value }));
}

/** Digit keys 1-9 address bookmark slots 0-8; anything else is not a slot. */
export function bookmarkSlot(code: string): number | null {
  const match = /^(?:Digit|Numpad)([1-9])$/.exec(code);
  return match ? Number(match[1]) - 1 : null;
}

const round = (value: number): number => Math.round(value * 1e4) / 1e4;
