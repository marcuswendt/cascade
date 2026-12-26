import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

// Studio's graphics-card view against the software renderer, on a real Dawn
// adapter. In a child process, so a native crash fails one test and not the
// runner; tried once more in a new one. Skips without an adapter.
//
// Measured on Apple Dawn (26 Dec 2026): at most 0.015% of covered pixels are more
// than 2 of 255 levels apart, all on edges that pass almost through a sample.
const PERCENT = 0.1;

// Lines and dots: at most this many more than 16 levels apart. Wide ones and dots
// are held to software drawn four times larger and averaged, because the canvas
// here moves corners to quarter pixels (see `finer` in the child).
const LINE_PERCENT = 1;

interface Compared { name: string; covered: number; over2: number; over16: number; percent: number; largest: number; unpacked: number }
interface Report { skip?: string; results: Compared[]; errors: string[] }

async function child<T = Report>(mode: string, context: { skip(note: string): never }, script = 'viewport-gpu-child'): Promise<T> {
  let failure: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', `tests/fixtures/${script}.ts`, mode], { timeout: 60_000, cwd: fileURLToPath(new URL('..', import.meta.url)) });
      const report = JSON.parse(stdout.trim().split('\n').pop() ?? '{}') as T & { skip?: string };
      if (report.skip) return context.skip(`no Dawn adapter here: ${report.skip}`);
      return report;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

describe('the graphics-card view under Dawn', () => {
  for (const { mode, count, least, bar } of [
    { mode: 'copies', count: 11, least: 10_000, bar: PERCENT },
    { mode: 'copy-lines', count: 6, least: 1_000, bar: LINE_PERCENT },
  ]) it(`draws packed ${mode} as the software renderer does, and as unpacked`, async (context) => {
    const { results, errors } = await child(mode, context);
    expect(errors).toEqual([]);
    expect(results).toHaveLength(count);
    for (const { name, covered, percent, unpacked } of results) {
      expect(covered, `${name} is hardly in the picture`).toBeGreaterThan(least);
      expect(percent, `${name}: percent of pixels apart`).toBeLessThanOrEqual(bar);
      expect(unpacked, `${name}: pixels apart from the scene unpacked`).toBeLessThanOrEqual(10);
    }
  }, 130_000);

  it('draws shaded faces as the software renderer does', async (context) => {
    const { results, errors } = await child('faces', context);
    expect(errors).toEqual([]);
    expect(results).toHaveLength(9);
    for (const { name, covered, over2, percent } of results) {
      expect(covered, `${name} is hardly in the picture`).toBeGreaterThan(10_000);
      expect(percent, `${name}: ${over2} of ${covered} pixels are more than 2 levels out`).toBeLessThanOrEqual(PERCENT);
    }
  }, 130_000);

  it('draws lines, dots and the grid as the software renderer does', async (context) => {
    const { results, errors } = await child('lines', context);
    expect(errors).toEqual([]);
    expect(results).toHaveLength(16);
    for (const { name, covered, over16, percent } of results) {
      expect(covered, `${name} is hardly in the picture`).toBeGreaterThan(1_000);
      expect(percent, `${name}: ${over16} of ${covered} pixels are more than 16 levels out`).toBeLessThanOrEqual(LINE_PERCENT);
    }
  }, 130_000);
});

// Render's pictures from the card, brought back over their background.
describe('drawing a picture on the graphics card', () => {
  interface Picture extends Omit<Compared, 'percent' | 'unpacked'> { size: number[]; percent2: number; percent16: number }
  interface Failures { results: { name: string; outcome: string; left: number }[]; errors: string[] }

  it('matches the software picture', async (context) => {
    const { results, errors } = await child<{ results: Picture[]; errors: string[] }>('images', context, 'draw-image-child');
    expect(errors).toEqual([]);
    expect(results).toHaveLength(9);
    expect(results.find(({ name }) => name === '4096')?.size).toEqual([4096, 4096]);
    for (const { name, covered, percent2, percent16 } of results) {
      expect(covered, `${name} is hardly in the picture`).toBeGreaterThan(5_000);
      // Faces alone, or else with lines and dots: dots are the furthest out, for the reason above.
      if (['transparent background', 'packed copies'].includes(name)) expect(percent2, `${name}: percent more than 2 levels out`).toBeLessThanOrEqual(PERCENT);
      else expect(percent16, `${name}: percent more than 16 levels out`).toBeLessThanOrEqual(LINE_PERCENT * 2);
    }
  }, 130_000);

  it('shades a ball by each kind of light', async (context) => {
    interface Lit { results: Record<string, { left: number[]; middle: number[]; right: number[]; covered: number; bytes: string }>; refused: string; errors: string[] }
    const { results, refused, errors } = await child<Lit>('lights', context, 'draw-image-child');
    expect(errors).toEqual([]);
    const of = (name: string) => results[name]!;
    const dark = [0, 0, 0, 255];
    expect(of('empty').bytes).toBe(of('none').bytes);
    for (const { covered } of Object.values(results)) expect(covered).toBe(of('none').covered);
    // Full light on a face is the face's own colour, and the same all round.
    for (const side of ['left', 'middle', 'right'] as const) expect(of('ambient')[side]).toEqual([204, 153, 102, 255]);
    // As strong at any distance: a new light five units off lights the front fully.
    expect(Math.abs(of('new light').middle[0]! - 204)).toBeLessThanOrEqual(3);
    expect(of('distant from the right').left).toEqual(dark);
    expect(of('distant from the right').right[0]).toBeGreaterThan(150);
    expect(of('distant, half as strong and a stop up').bytes).toBe(of('distant from the right').bytes);
    expect(of('point on the left').left[0]).toBeGreaterThan(150);
    expect(of('point on the left').right).toEqual(dark);
    expect(Math.abs(of('point on the left, far').left[0]! - of('point on the left').left[0]!)).toBeLessThan(60);
    expect(of('spot').middle[0]).toBeGreaterThan(190);
    expect([of('spot').left, of('spot').right]).toEqual([dark, dark]);
    expect(of('spot turned away').middle).toEqual(dark);
    expect(of('red and blue').left[0]).toBeGreaterThan(of('red and blue').right[0]!);
    expect(of('red and blue').right[2]).toBeGreaterThan(of('red and blue').left[2]!);
    expect(refused).toMatch(/at most 32 lights/);
  }, 130_000);

  it('shades by material and smooth normals, only under lights', async (context) => {
    interface Made { results: Record<string, { bytes: string; brightest: number; middle: number[] }>; plainHalf: number; shinyHalf: number; packed: number; errors: string[] }
    const { results, plainHalf, shinyHalf, packed, errors } = await child<Made>('materials', context, 'draw-image-child');
    expect(errors).toEqual([]);
    const of = (name: string) => results[name]!;
    expect(of('rough 1').bytes).toBe(of('plain').bytes);
    expect(of('unlit all').bytes).toBe(of('unlit plain').bytes);
    expect(of('shiny').brightest).toBeGreaterThan(of('plain').brightest + 10);
    expect(of('shiny smooth').bytes).not.toBe(of('shiny').bytes);
    expect(of('metal').bytes).not.toBe(of('shiny smooth').bytes);
    expect(of('glow').middle[2]).toBe(255);
    // The plain ball of the two, on the left, stays matte.
    expect(plainHalf).toBe(0);
    expect(shinyHalf).toBeGreaterThan(100);
    expect(packed).toBeLessThan(256 * 256 * 4 * 0.001);
  }, 130_000);

  it('rejects what it cannot draw, and leaves nothing on the card', async (context) => {
    const { results, errors } = await child<Failures>('failures', context, 'draw-image-child');
    expect(errors).toEqual([]);
    expect(results.filter(({ left }) => left !== 0)).toEqual([]);
    const stopped = expect.stringMatching(/card stopped/);
    expect(results.map(({ name, outcome }) => [name, outcome])).toEqual([
      ['ordinary', 'drawn'],
      ['too wide', expect.stringMatching(/over this graphics card's limit of \d+ pixels/)],
      ['too many bytes to hand back', expect.stringMatching(/more than this graphics card can hand back/)],
      ['too large a geometry', expect.stringMatching(/larger than this graphics card can hold/)],
      ['refused by the card', expect.stringMatching(/could not draw this: /)],
      ['ordinary again', 'drawn'],
      ['lost while drawing', stopped],
      ['lost before', stopped],
      ['renderer on a lost device', stopped],
    ]);
  }, 130_000);
});
