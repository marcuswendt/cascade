/**
 * `cascade check` scores the layout, which compares wires in pairs. On a level
 * of 7,800 nodes that took over a minute (0.28.0). Ratios within one run, not
 * wall-clock limits: see lookups.perf.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { scoreLayout, type EditableDocument } from '../../packages/runtime/src/edit/index.js';
import { tangledGraph } from '../fixtures/tangled-graph.js';

function fastest(document: unknown): number {
  let best = Infinity;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const start = performance.now();
    scoreLayout(document as EditableDocument, () => null);
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe('the layout score', () => {
  it('takes no more than in proportion on a graph eight times as big', () => {
    const small = fastest(tangledGraph(1_000));
    expect(fastest(tangledGraph(8_000))).toBeLessThan(small * 8);
  }, 300_000);
});
