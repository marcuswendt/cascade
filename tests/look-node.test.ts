import { describe, expect, it } from 'vitest';
import { blendLooks, executeLook, parseLooks } from '../packages/runtime/src/builtins/core/look.js';
import { fileNameFor } from '../packages/runtime/src/builtins/image/libraryOut.js';
import { coreNodeRegistration } from '../packages/runtime/src/builtins/core/index.js';

const table = [
  { name: 'dawn', hour: 6, topHue: 350, fog: 0.2, mode: 'a', size: [100, 200] },
  { name: 'noon', hour: 12, topHue: 10, fog: 0.4, mode: 'b', size: [200, 400] },
  { name: 'dusk', hour: 18, topHue: 200 },
];

describe('cascade.core.Look', () => {
  it('is registered', () => {
    expect(coreNodeRegistration('cascade.core.Look')?.definition.label).toBe('Look');
  });

  it('a whole index gives that look, without its name field', () => {
    const r = blendLooks(table, 1, false, []);
    expect(r).toEqual({ bundle: { hour: 12, topHue: 10, fog: 0.4, mode: 'b', size: [200, 400] }, name: 'noon', index: 1 });
  });

  it('a fractional index mixes numbers and lists, and switches text at the half', () => {
    const early = blendLooks(table, 0.25, false, []);
    expect(early.bundle.hour).toBeCloseTo(7.5);
    expect(early.bundle.size).toEqual([125, 250]);
    expect(early.bundle.mode).toBe('a');
    expect(early.name).toBe('dawn');
    const late = blendLooks(table, 0.75, false, []);
    expect(late.bundle.mode).toBe('b');
    expect(late.name).toBe('noon');
  });

  it('circular fields go the short way round', () => {
    expect(blendLooks(table, 0.5, false, ['*Hue']).bundle.topHue).toBeCloseTo(0);
    expect(blendLooks(table, 0.5, false, []).bundle.topHue).toBeCloseTo(180);
  });

  it('holds at the ends, or wraps', () => {
    expect(blendLooks(table, 9, false, []).name).toBe('dusk');
    expect(blendLooks(table, -3, false, []).name).toBe('dawn');
    expect(blendLooks(table, 2.5, true, []).bundle.hour).toBeCloseTo(12);
  });

  it("a field one look lacks takes the other look's", () => {
    expect(blendLooks(table, 1.5, false, []).bundle.fog).toBe(0.4);
  });

  it('executes onto its outputs', () => {
    const out: Record<string, unknown> = {};
    const outputs = Object.fromEntries(['bundle', 'name', 'index', 'count'].map((k) => [k, { set: (v: unknown) => { out[k] = v; } }]));
    executeLook({ props: { looks: JSON.stringify(table), index: 2, wrap: false, circular: '' }, outputs } as never);
    expect([out.name, out.index, out.count]).toEqual(['dusk', 2, 3]);
  });

  it('refuses a malformed table in one sentence', () => {
    expect(() => parseLooks('{')).toThrow(/not valid JSON/);
    expect(() => parseLooks('{"a":1}')).toThrow(/array of objects/);
  });
});

describe('Export Batch {label}', () => {
  it('names a file after its label, falling back to the name', () => {
    expect(fileNameFor('sky-{label}-{n:2}', 'img', 3, 'png', 'peak district dusk')).toBe('sky-peak district dusk-03.png');
    expect(fileNameFor('{label}', 'img', 1, 'png')).toBe('img.png');
  });
});
