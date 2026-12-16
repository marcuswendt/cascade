import { describe, expect, it } from 'vitest';
import { FrameCache } from '@/editor/panels/timeline/frameCache';

function cache(maxBytes?: number) {
  const disposed: string[] = [];
  return { disposed, cache: new FrameCache<string>(value => disposed.push(value), maxBytes) };
}

describe('frame cache fill', () => {
  it('keeps cooked frames and reports them as runs for the bar', () => {
    const { cache: c } = cache();
    for (const frame of [1, 2, 3, 6, 7]) c.set(frame, `f${frame}`, 10);
    expect(c.get(2)).toBe('f2');
    expect(c.has(4)).toBe(false);
    expect(c.spans(1, 10)).toEqual([{ start: 1, end: 3 }, { start: 6, end: 7 }]);
    expect(c.complete(1, 3)).toBe(true);
    expect(c.complete(1, 7)).toBe(false);
    expect(c.bytes).toBe(50);
  });

  it('frees a frame it replaces', () => {
    const { cache: c, disposed } = cache();
    c.set(1, 'old', 10);
    c.set(1, 'new', 10);
    expect(disposed).toEqual(['old']);
    expect(c.bytes).toBe(10);
  });

  it('refuses frames once its budget is spent, and says so', () => {
    const { cache: c, disposed } = cache(25);
    expect(c.set(1, 'a', 10)).toBe(true);
    expect(c.set(2, 'b', 10)).toBe(true);
    expect(c.set(3, 'c', 10)).toBe(false);
    expect(c.full).toBe(true);
    expect(disposed).toEqual(['c']);
  });
});

describe('frame cache invalidation', () => {
  it('a parameter change clears every frame and frees them', () => {
    const { cache: c, disposed } = cache();
    c.set(1, 'a', 1);
    c.set(2, 'b', 1);
    c.clear();
    expect(c.size).toBe(0);
    expect(c.bytes).toBe(0);
    expect(disposed).toEqual(['a', 'b']);
  });

  it('a cook that started before the change is not kept', () => {
    const { cache: c, disposed } = cache();
    const generation = c.generation;
    c.clear(); // the edit lands while the cook runs
    expect(c.set(5, 'stale', 1, generation)).toBe(false);
    expect(c.has(5)).toBe(false);
    expect(disposed).toEqual(['stale']);
  });

  it('a different output on display clears it; the same one does not', () => {
    const { cache: c } = cache();
    c.source('a:out');
    c.set(1, 'x', 1);
    c.source('a:out');
    expect(c.size).toBe(1);
    c.source('b:out');
    expect(c.size).toBe(0);
  });
});
