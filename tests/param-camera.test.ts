/**
 * The Viewer's camera for nodes that keep their camera in parameters: found by
 * prop names alone, and every gesture reduced to plain prop writes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bookmarkSlot, detectCameraRig, dollyChanges, isOrbiting, orbitChanges, panChanges, readCamera,
  snapshotCamera, snapshotChanges, viewPresetChanges, type CameraParam,
} from '../src/editor/viewport/paramCamera';
import { loadBookmarks, saveBookmarks } from '../src/editor/viewport/viewMemory';

const choices = (...values: string[]) => ({ choices: values.map((value) => ({ value, label: value })) });

function params(overrides: Record<string, unknown> = {}): CameraParam[] {
  const base: Record<string, unknown> = { camera: 'front', yaw: 0, pitch: 0, camDist: 4, fov: 32, zoom: 1, offsetX: 0, offsetY: 0, sunElevation: 18, ...overrides };
  return Object.entries(base).map(([name, value]) => ({
    name, value, defaultValue: name === 'camera' ? 'front' : name === 'camDist' ? 4 : name === 'zoom' || name === 'fov' ? (name === 'zoom' ? 1 : 32) : 0,
    options: name === 'camera' ? choices('front', 'orbit') : {},
  }));
}

const asMap = (changes: { name: string; value: unknown }[]) => Object.fromEntries(changes.map((c) => [c.name, c.value]));

describe('detectCameraRig', () => {
  it('maps roles by name and finds the orbit choice', () => {
    const rig = detectCameraRig(params())!;
    expect(rig.roles).toEqual({ yaw: 'yaw', pitch: 'pitch', distance: 'camDist', panX: 'offsetX', panY: 'offsetY', fov: 'fov', zoom: 'zoom', mode: 'camera' });
    expect(rig.orbitValue).toBe('orbit');
  });

  it('needs numeric yaw and pitch together', () => {
    expect(detectCameraRig([{ name: 'pitch', value: 0.5 }])).toBeNull();
    expect(detectCameraRig([{ name: 'yaw', value: 'x' }, { name: 'pitch', value: 0 }])).toBeNull();
  });

  it('drops a mode prop with no orbit-like choice', () => {
    const rig = detectCameraRig([{ name: 'yaw', value: 0 }, { name: 'pitch', value: 0 }, { name: 'camera', value: 'a', options: choices('a', 'b') }])!;
    expect(rig.roles.mode).toBeUndefined();
    expect(isOrbiting(rig, {})).toBe(true);
  });
});

describe('gestures', () => {
  const p = params();
  const rig = detectCameraRig(p)!;
  const values = readCamera(rig, p);

  it('orbit enters orbit mode and clamps pitch at the pole', () => {
    const changes = asMap(orbitChanges(rig, values, 10, 1000));
    expect(changes.camera).toBe('orbit');
    expect(changes.yaw).toBe(-4);
    expect(changes.pitch).toBe(89.9);
    expect(asMap(orbitChanges(rig, { ...values, mode: 'orbit' }, 1, 0)).camera).toBeUndefined();
  });

  it('dolly moves distance when orbiting and zoom when not', () => {
    expect(asMap(dollyChanges(rig, { ...values, mode: 'orbit' }, 1)).camDist).toBeCloseTo(4 / 1.1, 3);
    expect(asMap(dollyChanges(rig, values, 1)).zoom).toBeCloseTo(1.1, 3);
  });

  it('pan scales by the picture height and is opposite the drag in x', () => {
    const changes = asMap(panChanges(rig, values, 100, 100, 200));
    expect(changes.offsetX).toBeCloseTo(-1, 3);
    expect(changes.offsetY).toBeCloseTo(1, 3);
    expect(panChanges(rig, values, 1, 1, 0)).toEqual([]);
  });

  it('home restores defaults; named views set angles', () => {
    const moved = params({ camera: 'orbit', yaw: 50, camDist: 9 });
    const home = asMap(viewPresetChanges(rig, moved, readCamera(rig, moved), 'home'));
    expect(home).toMatchObject({ camera: 'front', yaw: 0, camDist: 4 });
    expect(asMap(viewPresetChanges(rig, p, values, 'top'))).toMatchObject({ camera: 'orbit', yaw: 0, pitch: -90 });
  });

  it('a snapshot round-trips to writes of camera props only', () => {
    const snap = snapshotCamera(rig, values);
    expect(snap.sunElevation).toBeUndefined();
    expect(asMap(snapshotChanges(rig, { ...snap, sunElevation: 3 }))).toEqual(snap);
  });

  it('slots come from digit codes 1-9', () => {
    expect(bookmarkSlot('Digit1')).toBe(0);
    expect(bookmarkSlot('Numpad9')).toBe(8);
    expect(bookmarkSlot('Digit0')).toBeNull();
    expect(bookmarkSlot('KeyA')).toBeNull();
  });
});

describe('bookmark storage', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    });
  });

  it('saves nine slots and the lock per key', () => {
    expect(loadBookmarks('a').slots).toHaveLength(9);
    const slots = Array(9).fill(null);
    slots[2] = { yaw: 10 };
    saveBookmarks('a', { slots, locked: true });
    expect(loadBookmarks('a')).toEqual({ slots, locked: true });
    expect(loadBookmarks('b').locked).toBe(false);
  });

  it('survives storage that throws', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('quota'); } });
    expect(() => saveBookmarks('a', { slots: [], locked: true })).not.toThrow();
    expect(loadBookmarks('a').locked).toBe(false);
  });
});
