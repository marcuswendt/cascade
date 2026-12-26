/** The example the loop guide points at keeps working, and shows what the guide says it does. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { openProjectGraph } from '@/cli/projectRuntime';
import type { Attribute, Geometry } from '../packages/contracts/src/index.js';

const heights = (geometry: Geometry): number[] => Array.from((geometry.point.P as Attribute).data as ArrayLike<number>)
  .filter((_, index) => index % 3 === 1);
const levels = (values: number[]): number[] => [...new Set(values.map(value => Math.round(value * 1000) / 1000))].sort((a, b) => a - b);

it('raises each tile by its number, and grows a spire a pass at a time', async () => {
  const file = fileURLToPath(new URL('../doc/examples/loops.cascade', import.meta.url));
  const opened = await openProjectGraph(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  try {
    const tiles = (await opened.cook('tiles_done', { frame: 1 })).outputs.get('tiles_done')?.get('geometry') as Geometry;
    // 36 tiles, each its own height, all standing on the sheet at 0.
    expect(levels(heights(tiles))).toHaveLength(37);
    expect(Math.max(...heights(tiles))).toBeCloseTo(3, 5);

    const spire = (await opened.cook('spire_done', { frame: 1 })).outputs.get('spire_done')?.get('geometry') as Geometry;
    // The sheet, the first step, then ten passes that each start from the last.
    expect(levels(heights(spire))).toHaveLength(12);
    expect(Math.max(...heights(spire))).toBeCloseTo(0.4 + 10 * (0.15 + 1.1) / 2, 5);
  } finally {
    await opened.dispose();
  }
});
