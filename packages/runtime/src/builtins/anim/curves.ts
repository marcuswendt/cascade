/**
 * Pure maths of the `anim` library: easing curves, keyframe sampling, seeded
 * wiggle, the text animators and the sequence timeline. No node, no clock: every
 * function takes the frame it is asked about, so the same frame always gives the
 * same answer (a render farm and a scrub agree).
 *
 * Frames follow `$F`: the first frame is 1. Keyframe channels on a prop live in
 * `packages/runtime/src/animation`; this file adds what a channel does not have
 * (cubic bezier, steps) for graphs that want a value on a wire.
 */
import { randomFromSeed } from "../core/random.js";

export const EASE_NAMES = ["linear", "ease-in", "ease-out", "ease-in-out", "cubic-bezier", "steps", "hold"] as const;
export type EaseName = (typeof EASE_NAMES)[number];

export const isEaseName = (value: unknown): value is EaseName =>
  typeof value === "string" && (EASE_NAMES as readonly string[]).includes(value);

export function assertEase(node: string, value: unknown): EaseName {
  if (isEaseName(value)) return value;
  throw new Error(`${node}: unknown ease "${String(value)}". Use one of: ${EASE_NAMES.join(", ")}.`);
}

export const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);

/** CSS-style cubic bezier through (0,0) and (1,1) with control points (x1,y1) and (x2,y2). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number, t: number): number {
  const x = clamp01(t);
  if (x === 0 || x === 1) return x;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (s: number) => ((ax * s + bx) * s + cx) * s;
  let lo = 0, hi = 1, s = x;
  for (let i = 0; i < 40; i++) {
    const v = sx(s);
    if (Math.abs(v - x) < 1e-7) break;
    if (v < x) lo = s; else hi = s;
    s = (lo + hi) / 2;
  }
  return ((ay * s + by) * s + cy) * s;
}

export interface EaseOptions {
  /** Control points x1, y1, x2, y2 for `cubic-bezier`. */
  readonly bezier?: readonly number[];
  /** Step count for `steps`. */
  readonly steps?: number;
}

/** Map progress 0..1 through a named curve; the result is 0 at 0 and 1 at 1 for every curve. */
export function applyEase(name: EaseName, progress: number, options: EaseOptions = {}): number {
  const t = clamp01(progress);
  switch (name) {
    case "linear": return t;
    case "ease-in": return cubicBezier(0.42, 0, 1, 1, t);
    case "ease-out": return cubicBezier(0, 0, 0.58, 1, t);
    case "ease-in-out": return cubicBezier(0.42, 0, 0.58, 1, t);
    case "cubic-bezier": {
      const b = options.bezier ?? [0.25, 0.1, 0.25, 1];
      return cubicBezier(b[0] ?? 0, b[1] ?? 0, b[2] ?? 1, b[3] ?? 1, t);
    }
    case "steps": {
      const n = Math.max(1, Math.floor(options.steps ?? 4));
      return t >= 1 ? 1 : Math.floor(t * n) / n;
    }
    case "hold": return t >= 1 ? 1 : 0;
  }
}

export interface KeyInput { readonly frame: number; readonly value: number; readonly ease?: string }

/** Read a keys list, naming the fix when it is wrong. */
export function readKeys(node: string, raw: unknown): KeyInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${node}: keys must be a non-empty list like [{ "frame": 1, "value": 0 }, { "frame": 25, "value": 1 }].`);
  }
  const keys = raw.map((key, i) => {
    const frame = Number((key as KeyInput)?.frame);
    const value = Number((key as KeyInput)?.value);
    if (!Number.isFinite(frame) || !Number.isFinite(value)) {
      throw new Error(`${node}: key ${i} needs numeric "frame" and "value" (got ${JSON.stringify(key)}).`);
    }
    const ease = (key as KeyInput).ease;
    if (ease !== undefined && ease !== "") assertEase(node, ease);
    return { frame, value, ease };
  });
  return keys.sort((a, b) => a.frame - b.frame);
}

/** Value at `frame`: ends are held, each segment uses the left key's ease (or `defaultEase`). */
export function sampleKeys(keys: readonly KeyInput[], frame: number, defaultEase: EaseName, options: EaseOptions = {}): number {
  const first = keys[0]!, last = keys[keys.length - 1]!;
  if (frame <= first.frame) return first.value;
  if (frame >= last.frame) return last.value;
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1]!.frame <= frame) i++;
  const a = keys[i]!, b = keys[i + 1]!;
  const span = b.frame - a.frame;
  if (span <= 0) return b.value;
  const ease = a.ease ? (a.ease as EaseName) : defaultEase;
  return a.value + (b.value - a.value) * applyEase(ease, (frame - a.frame) / span, options);
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** Seeded smooth noise in [-1, 1] at position x (lattice values from the core Random hash). */
export function valueNoise(seed: number, x: number): number {
  const i = Math.floor(x);
  const a = randomFromSeed(seed, i) * 2 - 1;
  const b = randomFromSeed(seed, i + 1) * 2 - 1;
  return a + (b - a) * smooth(x - i);
}

/** Sum of octaves of value noise, normalised to stay within [-1, 1]. */
export function wiggleValue(seed: number, seconds: number, frequency: number, octaves: number): number {
  let sum = 0, norm = 0, amp = 1, freq = frequency;
  const count = Math.max(1, Math.min(8, Math.floor(octaves)));
  for (let o = 0; o < count; o++) {
    sum += amp * valueNoise(seed + o * 7919, seconds * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

// ---------------------------------------------------------------- text

export const TEXT_MODES = ["decode", "typewriter", "counter", "clock"] as const;
export type TextMode = (typeof TEXT_MODES)[number];

export function assertMode(node: string, value: unknown): TextMode {
  if ((TEXT_MODES as readonly string[]).includes(value as string)) return value as TextMode;
  throw new Error(`${node}: unknown mode "${String(value)}". Use one of: ${TEXT_MODES.join(", ")}.`);
}

export interface TextTiming {
  /** The frame being drawn ($F). */
  readonly frame: number;
  /** Frame the effect starts on. */
  readonly start: number;
  /** Frames from the first letter starting to the last finishing. */
  readonly duration: number;
}

const progressOf = (t: TextTiming): number => (t.duration <= 0 ? (t.frame >= t.start ? 1 : 0) : clamp01((t.frame - t.start) / t.duration));

export interface DecodeOptions {
  readonly charset: string;
  readonly seed: number;
  /** Frames a letter keeps cycling random glyphs before it locks. */
  readonly settle: number;
  /** Frames between glyph changes while cycling. */
  readonly rate: number;
  /** Show cycling glyphs for letters that have not started (otherwise blank). */
  readonly scrambleBefore: boolean;
}

/**
 * Letter by letter decode. Letter i starts cycling at start + i * stagger and
 * locks `settle` frames later; the stagger is spread so the last letter locks at
 * start + duration. Spaces and line breaks always stay.
 */
export function decodeText(text: string, timing: TextTiming, opts: DecodeOptions): string {
  const letters = [...text];
  const charset = [...(opts.charset || "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")];
  const settle = Math.max(1, opts.settle);
  const rate = Math.max(1, opts.rate);
  const count = letters.length;
  const stagger = count > 1 ? Math.max(0, (timing.duration - settle) / (count - 1)) : 0;
  const local = timing.frame - timing.start;
  let out = "";
  let index = 0;
  for (const ch of letters) {
    const i = index++;
    if (/\s/.test(ch)) { out += ch; continue; }
    const age = local - i * stagger;
    if (age >= settle) { out += ch; continue; }
    if (age < 0 && !opts.scrambleBefore) { out += " "; continue; }
    const tick = Math.floor(Math.max(0, age) / rate);
    out += charset[Math.floor(randomFromSeed(opts.seed + i * 131, tick) * charset.length)]!;
  }
  return out;
}

export interface TypewriterOptions {
  /** Cursor glyph drawn after the last typed letter, blinking; empty for none. */
  readonly cursor: string;
  readonly fps: number;
}

export function typewriterText(text: string, timing: TextTiming, opts: TypewriterOptions): string {
  const letters = [...text];
  const shown = Math.min(letters.length, Math.floor(progressOf(timing) * letters.length + 1e-9));
  const typed = letters.slice(0, shown).join("");
  if (!opts.cursor) return typed;
  const on = Math.floor(((timing.frame - 1) / Math.max(1, opts.fps)) * 2) % 2 === 0;
  return typed + (shown < letters.length || on ? opts.cursor : " ");
}

export interface CounterOptions {
  readonly from: number;
  readonly to: number;
  readonly decimals: number;
  /** Minimum digits before the point, padded with zeros. */
  readonly pad: number;
  readonly prefix: string;
  readonly suffix: string;
  readonly ease: EaseName;
}

export function counterValue(timing: TextTiming, opts: CounterOptions): number {
  return opts.from + (opts.to - opts.from) * applyEase(opts.ease, progressOf(timing));
}

export function counterText(timing: TextTiming, opts: CounterOptions): string {
  const value = counterValue(timing, opts);
  const places = Math.max(0, Math.min(8, Math.floor(opts.decimals)));
  const fixed = Math.abs(value).toFixed(places);
  const [whole = "0", fraction] = fixed.split(".");
  const sign = value < 0 && Number(fixed) !== 0 ? "-" : "";
  const body = `${whole.padStart(Math.max(0, Math.floor(opts.pad)), "0")}${fraction ? `.${fraction}` : ""}`;
  return `${opts.prefix}${sign}${body}${opts.suffix}`;
}

export function parseClock(node: string, raw: string): number {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(raw.trim());
  if (!match) throw new Error(`${node}: clockStart "${raw}" is not a time. Write hh:mm:ss, for example 06:42:10.`);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
}

export interface ClockOptions {
  /** Clock time at `start`, in seconds of the day. */
  readonly startSeconds: number;
  /** Clock seconds that pass per real second. */
  readonly rate: number;
  readonly fps: number;
  readonly showSeconds: boolean;
  /** Blink the colons once a second (visible in the first half of each second). */
  readonly blink: boolean;
  /** Drawn where a hidden colon would be. A space keeps the width close in most fonts. */
  readonly colonOff: string;
}

export function clockText(timing: TextTiming, opts: ClockOptions): string {
  const real = Math.max(0, timing.frame - timing.start) / Math.max(1, opts.fps);
  const total = Math.floor(opts.startSeconds + real * opts.rate);
  const day = ((total % 86400) + 86400) % 86400;
  const two = (n: number) => String(n).padStart(2, "0");
  const colon = !opts.blink || real % 1 < 0.5 ? ":" : opts.colonOff;
  const hh = two(Math.floor(day / 3600)), mm = two(Math.floor((day % 3600) / 60)), ss = two(day % 60);
  return opts.showSeconds ? `${hh}${colon}${mm}${colon}${ss}` : `${hh}${colon}${mm}`;
}

// ---------------------------------------------------------------- sequence

export interface ShotInput {
  readonly name: string;
  readonly start: number;
  readonly duration: number;
  readonly in: number;
  readonly out: number;
}

export function readShots(node: string, raw: unknown): ShotInput[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${node}: shots must be a list like [{ "name": "clock", "start": 1, "duration": 50, "in": 5, "out": 5 }].`);
  }
  return raw.map((shot, i) => {
    const s = shot as Record<string, unknown>;
    const start = Number(s?.start), duration = Number(s?.duration);
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) {
      throw new Error(`${node}: shot ${i} needs numeric "start" and a "duration" above 0 (got ${JSON.stringify(shot)}).`);
    }
    return {
      name: typeof s.name === "string" && s.name ? s.name : `shot${i + 1}`,
      start, duration,
      in: Math.max(0, Number(s.in) || 0),
      out: Math.max(0, Number(s.out) || 0),
    };
  });
}

export interface ShotState {
  readonly index: number;
  readonly name: string;
  /** Frames since the shot started (0 on its first frame). */
  readonly local: number;
  readonly progress: number;
  /** Fade 0..1 from the shot's in and out lengths. */
  readonly opacity: number;
}

/** The active shot at `frame`; where shots overlap the one that started last wins. */
export function activeShot(shots: readonly ShotInput[], frame: number, ease: EaseName, options: EaseOptions = {}): ShotState | null {
  let found = -1;
  shots.forEach((shot, i) => {
    if (frame >= shot.start && frame < shot.start + shot.duration && (found < 0 || shot.start >= shots[found]!.start)) found = i;
  });
  if (found < 0) return null;
  const shot = shots[found]!;
  const local = frame - shot.start;
  const fadeIn = shot.in > 0 ? applyEase(ease, local / shot.in, options) : 1;
  const fadeOut = shot.out > 0 ? applyEase(ease, (shot.duration - local) / shot.out, options) : 1;
  return { index: found, name: shot.name, local, progress: local / shot.duration, opacity: fadeIn * fadeOut };
}
