/**
 * `cascade.anim.*`: easing, keyframes, wiggle, text animators and the sequence
 * timeline. Pure functions of the frame, so every assertion is exact.
 */
import { describe, expect, it } from 'vitest';

import {
  activeShot, applyEase, clockText, counterText, cubicBezier, decodeText, readKeys, readShots, sampleKeys,
  typewriterText, wiggleValue, parseClock, assertEase, assertMode,
} from '../packages/runtime/src/builtins/anim/curves.js';
import { animNodeRegistrations } from '../packages/runtime/src/builtins/anim/index.js';
import { builtinNodeRegistration } from '../packages/runtime/src/builtins/index.js';
import { undeclaredLibraryErrors } from '../packages/runtime/src/libraries.js';

describe('easing', () => {
  it('every curve starts at 0 and ends at 1, and clamps outside', () => {
    for (const name of ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier', 'steps', 'hold'] as const) {
      expect(applyEase(name, 0)).toBeCloseTo(0, 6);
      expect(applyEase(name, 1)).toBeCloseTo(1, 6);
      expect(applyEase(name, -3)).toBeCloseTo(0, 6);
      expect(applyEase(name, 9)).toBeCloseTo(1, 6);
    }
  });
  it('ease-in is slow first, ease-out fast first, in-out symmetric', () => {
    expect(applyEase('ease-in', 0.25)).toBeLessThan(0.25);
    expect(applyEase('ease-out', 0.25)).toBeGreaterThan(0.25);
    expect(applyEase('ease-in-out', 0.5)).toBeCloseTo(0.5, 5);
  });
  it('a cubic bezier on the diagonal is linear', () => {
    expect(cubicBezier(1 / 3, 1 / 3, 2 / 3, 2 / 3, 0.37)).toBeCloseTo(0.37, 4);
  });
  it('steps hold until the next step; hold jumps at the end', () => {
    expect(applyEase('steps', 0.3, { steps: 4 })).toBe(0.25);
    expect(applyEase('steps', 0.99, { steps: 4 })).toBe(0.75);
    expect(applyEase('hold', 0.99)).toBe(0);
  });
  it('names the valid choices for a wrong ease or mode', () => {
    expect(() => assertEase('n', 'easy')).toThrow(/Use one of: linear, ease-in/);
    expect(() => assertMode('n', 'type')).toThrow(/Use one of: decode, typewriter, counter, clock/);
  });
});

describe('Keyframes', () => {
  const keys = readKeys('k', [{ frame: 11, value: 10 }, { frame: 1, value: 0 }]);
  it('sorts keys, holds the ends and interpolates', () => {
    expect(sampleKeys(keys, -5, 'linear')).toBe(0);
    expect(sampleKeys(keys, 6, 'linear')).toBe(5);
    expect(sampleKeys(keys, 99, 'linear')).toBe(10);
    expect(sampleKeys(keys, 6, 'ease-in-out')).toBeCloseTo(5, 5);
    expect(sampleKeys(keys, 3, 'ease-in')).toBeLessThan(2);
  });
  it('a key ease overrides the default for the segment that leaves it', () => {
    const k = readKeys('k', [{ frame: 1, value: 0, ease: 'hold' }, { frame: 11, value: 10 }]);
    expect(sampleKeys(k, 10, 'linear')).toBe(0);
  });
  it('names the fix for bad keys', () => {
    expect(() => readKeys('k', [])).toThrow(/non-empty list like/);
    expect(() => readKeys('k', [{ frame: 'a', value: 1 }])).toThrow(/key 0 needs numeric/);
    expect(() => readKeys('k', [{ frame: 1, value: 1, ease: 'zoom' }])).toThrow(/unknown ease "zoom"/);
  });
});

describe('Wiggle', () => {
  it('is deterministic, bounded and seed dependent', () => {
    const a = wiggleValue(3, 1.37, 2, 2);
    expect(wiggleValue(3, 1.37, 2, 2)).toBe(a);
    expect(wiggleValue(4, 1.37, 2, 2)).not.toBe(a);
    for (let i = 0; i < 200; i++) expect(Math.abs(wiggleValue(7, i / 25, 3, 3))).toBeLessThanOrEqual(1);
  });
  it('is continuous between frames', () => {
    expect(Math.abs(wiggleValue(1, 0.5, 2, 1) - wiggleValue(1, 0.5 + 1e-4, 2, 1))).toBeLessThan(1e-3);
  });
});

describe('TextAnimate', () => {
  const decode = { charset: 'XYZ', seed: 1, settle: 8, rate: 2, scrambleBefore: false };
  const timing = (frame: number) => ({ frame, start: 1, duration: 25 });
  it('decode: blank before, locked after, spaces kept, half way mixes locked and cycling', () => {
    expect(decodeText('AB CD', timing(0), decode)).toBe('     ');
    expect(decodeText('AB CD', timing(40), decode)).toBe('AB CD');
    const mid = decodeText('LONDON PARIS', timing(13), decode);
    expect(mid).toHaveLength(12);
    expect(mid[6]).toBe(' ');
    expect(mid.startsWith('L')).toBe(true);
    expect(mid).not.toBe('LONDON PARIS');
    expect(decodeText('LONDON PARIS', timing(13), decode)).toBe(mid);
  });
  it('decode: the last letter locks exactly at start + duration', () => {
    expect(decodeText('ABCDEF', timing(26), decode)).toBe('ABCDEF');
    expect(decodeText('ABCDEF', timing(25), decode)).not.toBe('ABCDEF');
  });
  it('typewriter reveals letters in order and blinks a cursor', () => {
    const o = { cursor: '_', fps: 25 };
    expect(typewriterText('HELLO', { frame: 1, start: 1, duration: 10 }, { cursor: '', fps: 25 })).toBe('');
    expect(typewriterText('HELLO', { frame: 5, start: 1, duration: 10 }, { cursor: '', fps: 25 })).toBe('HE');
    expect(typewriterText('HELLO', { frame: 99, start: 1, duration: 10 }, { cursor: '', fps: 25 })).toBe('HELLO');
    expect(typewriterText('HELLO', { frame: 5, start: 1, duration: 10 }, o)).toBe('HE_');
  });
  it('counter counts a to b, pads, and ends exactly on b', () => {
    const o = { from: 0, to: 18, decimals: 0, pad: 2, prefix: '', suffix: '°C', ease: 'linear' as const };
    expect(counterText({ frame: 1, start: 1, duration: 20 }, o)).toBe('00°C');
    expect(counterText({ frame: 11, start: 1, duration: 20 }, o)).toBe('09°C');
    expect(counterText({ frame: 99, start: 1, duration: 20 }, o)).toBe('18°C');
    expect(counterText({ frame: 99, start: 1, duration: 20 }, { ...o, to: 2.5, decimals: 1, pad: 0, suffix: '' })).toBe('2.5');
  });
  it('clock ticks once a second and blinks the colon', () => {
    const o = { startSeconds: parseClock('c', '06:42:10'), rate: 1, fps: 25, showSeconds: true, blink: true, colonOff: ' ' };
    const at = (frame: number) => clockText({ frame, start: 1, duration: 0 }, o);
    expect(at(1)).toBe('06:42:10');
    expect(at(14)).toBe('06 42 10');
    expect(at(26)).toBe('06:42:11');
    expect(at(26 + 25 * 50)).toBe('06:43:01');
    expect(() => parseClock('c', 'noon')).toThrow(/Write hh:mm:ss/);
  });
});

describe('Sequence', () => {
  const shots = readShots('s', [
    { name: 'clock', start: 1, duration: 50, in: 5, out: 10 },
    { name: 'title', start: 51, duration: 25 },
  ]);
  it('finds the active shot with local time, progress and fades', () => {
    expect(activeShot(shots, 1, 'linear')).toMatchObject({ name: 'clock', index: 0, local: 0, opacity: 0 });
    expect(activeShot(shots, 4, 'linear')!.opacity).toBeCloseTo(0.6, 5);
    expect(activeShot(shots, 20, 'linear')).toMatchObject({ opacity: 1, local: 19 });
    expect(activeShot(shots, 46, 'linear')!.opacity).toBeCloseTo(0.5, 5);
    expect(activeShot(shots, 51, 'linear')).toMatchObject({ name: 'title', index: 1, opacity: 1 });
    expect(activeShot(shots, 76, 'linear')).toBeNull();
  });
  it('names the fix for a bad shot list', () => {
    expect(() => readShots('s', [{ name: 'x', start: 1, duration: 0 }])).toThrow(/"duration" above 0/);
  });
});

describe('the optional library', () => {
  it('registers five nodes under cascade.anim and resolves them as built-ins', () => {
    expect(animNodeRegistrations.map((r) => r.moduleId).sort()).toEqual([
      'cascade.anim.Ease', 'cascade.anim.Keyframes', 'cascade.anim.Sequence', 'cascade.anim.TextAnimate', 'cascade.anim.Wiggle',
    ]);
    expect(builtinNodeRegistration('cascade.anim.Keyframes')).toBeDefined();
  });
  it('check refuses the library until the project declares it, naming the fix', () => {
    const errors = undeclaredLibraryErrors([{ id: 'k', module: 'cascade.anim.Keyframes' }], []);
    expect(errors[0]).toMatch(/Add "libraries": \["anim"\] to cascade.json/);
    expect(undeclaredLibraryErrors([{ id: 'k', module: 'cascade.anim.Keyframes' }], ['anim'])).toEqual([]);
  });
});
