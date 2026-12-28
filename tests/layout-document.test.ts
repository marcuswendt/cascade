import { describe, expect, it } from 'vitest';
import { layoutDocument, scoreLayout, type EditableDocument } from '../packages/runtime/src/edit/index.js';
import { estimateNodeSize, scoreLevel, type ScoreBox } from '../packages/runtime/src/layout/index.js';
import { refineLevel } from '../packages/runtime/src/layout/refine.js';
import { curvesCross, wireCurve, type Polyline } from '../packages/runtime/src/layout/score.js';
import { tangledGraph } from './fixtures/tangled-graph.js';

const ports = () => null;
const node = (id: string, x: number, y: number, extra = {}) => ({ id, module: 'test.Step', position: [x, y], ...extra });
const wire = (from: string, to: string, input = 0) => [[from, 0, 'out'], [to, input, `in${input}`]];
const graph = (nodes: unknown[], connections: unknown[] = [], annotations: unknown[] = []) =>
  ({ version: 1, nodes, connections, annotations }) as unknown as EditableDocument;
const at = (document: EditableDocument, id: string) =>
  [...document.nodes, ...(document.annotations ?? [])].find((element) => element.id === id)!.position as [number, number];

describe('scoreLevel', () => {
  const box = (id: string, x: number, y: number, extra: Partial<ScoreBox> = {}): ScoreBox => ({ id, x, y, width: 80, height: 60, body: [0, 10, 80, 50], ...extra });
  const link = (from: string, to: string) => ({ from, to, start: [40, 56] as const, end: [40, 6] as const });

  it('counts a crossing, but not wires that share a dot', () => {
    const boxes = [box('a', 0, 0), box('b', 300, 0), box('c', 0, 300), box('d', 300, 300)];
    expect(scoreLevel(boxes, [link('a', 'd'), link('b', 'c')]).crossings).toBe(1);
    expect(scoreLevel(boxes, [link('a', 'c'), link('a', 'd')]).crossings).toBe(0);
  });

  it('rules out no crossing by its bounds, whichever way the wires run', () => {
    const { nodes, connections } = tangledGraph(120);
    const at = new Map(nodes.map(({ id, position: [x, y] }) => [id, { x, y }]));
    const curves = connections.map(([from, to]) => wireCurve({ from: '', to: '', start: [40, 56], end: [40, 6] }, at.get(from![0])!, at.get(to![0])!));
    const side = (a: readonly number[], b: readonly number[], c: readonly number[]) => (b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!) > 0;
    const near = (a: readonly number[], b: readonly number[]) => Math.abs(a[0]! - b[0]!) < 0.5 && Math.abs(a[1]! - b[1]!) < 0.5;
    /** Every segment against every other. */
    const crossing = (a: Polyline, b: Polyline) => {
      const first = near(a[0]!, b[0]!) ? 1 : 0, last = near(a[a.length - 1]!, b[b.length - 1]!) ? 1 : 0;
      for (let i = first; i < a.length - 1 - last; i += 1) for (let j = first; j < b.length - 1 - last; j += 1) {
        const p = a[i]!, q = a[i + 1]!, r = b[j]!, s = b[j + 1]!;
        if (side(r, s, p) !== side(r, s, q) && side(p, q, r) !== side(p, q, s)) return true;
      }
      return false;
    };
    let found = 0;
    curves.forEach((a, index) => curves.slice(index + 1).forEach((b) => {
      const expected = crossing(a, b);
      if (expected) found += 1;
      if (curvesCross(a, b) !== expected) throw new Error(`wires ${index} and ${curves.indexOf(b)}: expected ${expected}`);
    }));
    expect(found).toBeGreaterThan(100);
  });

  it('counts wires behind boxes and captions, and its own caption apart', () => {
    const caption = [0, 62, 80, 80] as const;
    const score = scoreLevel([box('a', 0, 0, { caption }), box('b', 0, 200, { caption }), box('c', 0, 400)], [link('a', 'c')]);
    expect(score).toMatchObject({ behindBox: 1, captionHits: 1, ownCaptionHits: 1, cost: 10 });
  });

  it('a caption on the right is clear of the wire below its dot, and is in the footprint', () => {
    const score = (extra: object) => scoreLayout(graph([node('a', 0, 0, { comment: 'What this step is for', ...extra }), node('b', 0, 300)], [wire('a', 'b')]), ports);
    expect(score({}).ownCaptionHits).toBe(1);
    expect(score({ captionSide: 'right' })).toMatchObject({ ownCaptionHits: 0, cost: 0 });
    const size = (captionSide?: 'right') => estimateNodeSize({ name: 'a', inputs: [], outputs: ['dot'], comment: 'word '.repeat(60), ...(captionSide ? { captionSide } : {}) });
    const right = size('right');
    expect(right.caption!.slice(0, 2)).toEqual([51, 50]);
    expect([right.width, right.height]).toEqual(right.caption!.slice(2));
    expect(right.label).toEqual(size().label);
  });

  it('does not count a straight wire that runs along the edge of a box', () => {
    const boxes = [box('a', 47, 0), box('b', 87, 170), box('c', 47, 400)];
    expect(scoreLevel(boxes, [link('a', 'c')]).behindBox).toBe(0);
  });

  it('stops refining when its work is spent', () => {
    const tangled = () => Array.from({ length: 40 }, (_, i) => box(`n${i}`, (i % 8) * 200, Math.floor(i / 8) * 200));
    const links = Array.from({ length: 32 }, (_, i) => link(`n${i}`, `n${8 * (Math.floor(i / 8) + 1) + ((i * 5 + 3) % 8)}`));
    const refine = (work: number) => {
      const boxes = tangled();
      return { boxes, spent: refineLevel(boxes, links, { fixed: new Set(), bounds: () => [-Infinity, Infinity], work }) };
    };
    expect(refine(0)).toEqual({ boxes: tangled(), spent: 0 });
    // One try more than the budget at most.
    expect(refine(20_000).spent).toBeLessThan(22_000);
    expect(refine(1e9).spent).toBeGreaterThan(22_000);
    expect(scoreLevel(refine(1e9).boxes, links).cost).toBeLessThan(scoreLevel(tangled(), links).cost);
  });

  it('counts wires running up, and nodes just off a row or column', () => {
    expect(scoreLevel([box('a', 0, 300), box('b', 0, 0)], [link('a', 'b')]).upward).toBe(1);
    expect(scoreLevel([box('a', 0, 0), box('b', 200, 0), box('c', 400, 8)], []).details.misaligned).toEqual(['c row']);
  });
});

describe('layoutDocument', () => {
  const tangle = () => graph(
    [node('a', 0, 400), node('b', 20, 410), node('c', 300, 0), node('d', 10, 0)],
    [wire('a', 'c'), wire('b', 'd'), wire('a', 'd', 1)],
  );

  it('untangles a graph and reports the score it leaves', () => {
    const document = tangle();
    const result = layoutDocument(document, ports);
    expect(result.before.cost).toBeGreaterThan(0);
    expect(result.after.cost).toBe(0);
    expect(scoreLayout(document, ports).cost).toBe(0);
  });

  it('changes positions only, and nothing in a clean graph', () => {
    const document = tangle();
    const bare = (from: EditableDocument) => from.nodes.map(({ position: _, ...rest }) => rest);
    const before = structuredClone(document);
    layoutDocument(document, ports);
    expect(bare(document)).toEqual(bare(before));
    expect(document.connections).toEqual(before.connections);
    const tidy = structuredClone(document);
    expect(layoutDocument(document, ports).moved).toEqual([]);
    expect(document).toEqual(tidy);
  });

  it('never moves a pinned node', () => {
    const document = tangle();
    layoutDocument(document, ports, { pinned: ['a'] });
    expect(at(document, 'a')).toEqual([0, 400]);
  });

  it('keeps three unlinked nodes on one row', () => {
    const document = graph(
      [node('x', 0, 0), node('y', 30, 2), node('z', 600, 0), node('early', 600, 300), node('end', 0, 200)],
      [wire('early', 'z'), wire('x', 'end'), wire('y', 'end', 1), wire('z', 'end', 2)],
    );
    expect(layoutDocument(document, ports).after.cost).toBe(0);
    expect(new Set(['x', 'y', 'z'].map((id) => at(document, id)[1])).size).toBe(1);
  });

  it('moves a label with its node', () => {
    const document = graph([node('a', 0, 100), node('b', 30, 110)], [wire('a', 'b')], [{ id: 'tag', type: 'Text', content: 'Start', position: [30, 60] }]);
    layoutDocument(document, ports);
    expect(at(document, 'tag')).toEqual([at(document, 'b')[0], at(document, 'b')[1] - 50]);
  });

  it('counts a node straddling a frame, not one drawn inside it', () => {
    const frame = { id: 'frame', type: 'Group', position: [0, 0], size: { width: 400, height: 300 }, containedElements: [] };
    expect(scoreLayout(graph([node('in', 40, 60)], [], [frame]), ports).overlaps).toBe(0);
    expect(scoreLayout(graph([node('edge', 360, 60)], [], [frame]), ports).overlaps).toBe(1);
  });

  it('lays out one subnet when asked, and leaves the rest', () => {
    const document = graph(
      [node('net', 0, 0), node('over', 10, 0), node('p', 0, 300, { parent: 'net' }), node('q', 0, 0, { parent: 'net' })],
      [wire('p', 'q')],
    );
    const result = layoutDocument(document, ports, { in: 'net' });
    expect(result.levels).toEqual(['net']);
    expect(result.after.cost).toBe(0);
    expect(at(document, 'over')).toEqual([10, 0]);
  });
});
