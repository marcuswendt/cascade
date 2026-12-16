// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Transport } from '@/editor/panels/timeline/transport';

const range = { start: 1, end: 10, fps: 10, loop: false };

function transport(overrides: Partial<typeof range> = {}) {
  return new Transport({ ...range, ...overrides });
}

describe('transport stepping and jumps', () => {
  it('starts at the range start and clamps every move', () => {
    const t = transport();
    expect(t.frame).toBe(1);
    expect(t.step(-5)).toBe(1);
    expect(t.step(3)).toBe(4);
    expect(t.toEnd()).toBe(10);
    expect(t.step(4)).toBe(10);
    expect(t.toStart()).toBe(1);
  });

  it('pauses when a step or a scrub happens mid-playback', () => {
    const t = transport();
    t.play(0);
    expect(t.playing).toBe(true);
    t.step(1);
    expect(t.playing).toBe(false);
  });

  it('rounds a typed frame', () => {
    const t = transport();
    expect(t.setFrame(4.6)).toBe(5);
  });
});

describe('playback against the wall clock', () => {
  it('advances in real time at the given fps', () => {
    const t = transport();
    t.play(0);
    expect(t.advance(50)).toBeNull();      // half a frame at 10fps
    expect(t.advance(100)).toBe(2);
    expect(t.advance(300)).toBe(4);
  });

  it('drops frames rather than queuing them while a cook runs', () => {
    const t = transport();
    t.play(0);
    expect(t.advance(100, true)).toBeNull();
    expect(t.advance(200, true)).toBeNull();
    expect(t.dropped).toBe(2);
    // Real time has moved on by 300ms, so the next free tick lands on frame 4 —
    // it does not replay the two frames it skipped.
    expect(t.advance(300, false)).toBe(4);
  });

  it('stops at the end when not looping', () => {
    const t = transport();
    t.play(0);
    expect(t.advance(2000)).toBe(10);
    expect(t.playing).toBe(false);
    expect(t.advance(3000)).toBeNull();
  });

  it('wraps to the start when looping', () => {
    const t = transport({ loop: true });
    t.play(0);
    expect(t.advance(1000)).toBe(1);   // 10 frames on, back to the start
    expect(t.playing).toBe(true);
    expect(t.advance(1200)).toBe(3);
  });

  it('replays from the start when play is pressed on the last frame', () => {
    const t = transport();
    t.toEnd();
    t.play(0);
    expect(t.frame).toBe(1);
    expect(t.playing).toBe(true);
  });

  it('re-anchors on a scrub so playback resumes from where the head is', () => {
    const t = transport();
    t.setFrame(5, 1000);
    t.play(1000);
    expect(t.advance(1100)).toBe(6);
  });

  it('keeps the frame inside a range that shrinks under it', () => {
    const t = transport();
    t.setFrame(9);
    t.setRange({ end: 4 });
    expect(t.frame).toBe(4);
  });
});

describe('realtime mode with a frame cache', () => {
  it('shows a cached frame while a cook is still running, and drops an uncached one', () => {
    const t = transport();
    const cached = new Set([2]);
    t.play(0);
    expect(t.advance(100, true, f => cached.has(f))).toBe(2);
    expect(t.advance(200, true, f => cached.has(f))).toBeNull();
    expect(t.dropped).toBe(1);
  });
});

describe('sequential mode', () => {
  function sequential(overrides: Partial<typeof range> = {}) {
    const t = transport(overrides);
    t.mode = 'sequential';
    return t;
  }

  it('shows every frame, waiting for a slow cook instead of dropping', () => {
    const t = sequential();
    t.play(0);
    expect(t.advance(100, true)).toBeNull();   // frame 2 is due but frame 1 still cooks
    expect(t.advance(500, true)).toBeNull();
    expect(t.advance(600, false)).toBe(2);     // late: one frame on, not frame 7
    expect(t.dropped).toBe(0);
    // The clock restarted at frame 2, so frame 3 gets its full 100ms.
    expect(t.advance(650, false)).toBeNull();
    expect(t.advance(700, false)).toBe(3);
  });

  it('never plays faster than the fps', () => {
    const t = sequential();
    t.play(0);
    expect(t.advance(50)).toBeNull();
    expect(t.advance(100)).toBe(2);
    expect(t.advance(150)).toBeNull();
    expect(t.advance(200)).toBe(3);
  });

  it('shows a cached frame without waiting for the cook in flight', () => {
    const t = sequential();
    t.play(0);
    expect(t.advance(100, true, f => f === 2)).toBe(2);
  });

  it('plays in real time once every frame is cached', () => {
    const t = sequential();
    t.play(0);
    expect(t.advance(300, false, () => true, true)).toBe(4);
  });

  it('wraps when looping and stops at the end when not', () => {
    const looping = sequential({ loop: true });
    looping.setFrame(10);
    looping.play(0);
    expect(looping.advance(100)).toBe(1);
    const once = sequential();
    once.setFrame(10);
    once.play(0); // on the last frame: restarts from the start
    expect(once.frame).toBe(1);
    once.setFrame(10, 0);
    expect(once.advance(100)).toBeNull();
    expect(once.playing).toBe(false);
  });
});
