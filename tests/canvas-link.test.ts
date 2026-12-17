/**
 * The Link module on a line annotation (queue item aqi_93c7229e240d65225d88):
 * `from` / `to` element ids, an optional `label` and a `mark` of open, picked
 * or dropped. All optional, so a graph saved before Links loads and saves back
 * unchanged.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { LineAnnotation } from '@/nodes/annotations/Line';
import { linkMark, pickLink, type CascadeDocumentLink } from '../packages/contracts/src/link';
import { edgeToward, elementBoxes, linkEnds, linkMarkStyle } from '../packages/canvas/src/link';
import { pasteClipboardData } from '../packages/canvas/src/canvas/clipboardOps';
import type { LineLink } from '../packages/canvas/src/types';

const oldGraph = () => ({
  version: '0.2',
  nodes: [],
  annotations: [
    { id: 'note', type: 'Text', position: [0, 0], content: 'hello', size: { width: 100, height: 40 } },
    { id: 'line', type: 'Line', position: [10, 20], endPosition: [110, 220], style: { strokeWidth: 3 } },
  ],
});

describe('Link fields in the graph file', () => {
  it('loads and saves a graph from before Links unchanged', () => {
    const before = oldGraph();
    const json = Graph.fromJSON(before as any).toJSON();
    expect(json.annotations).toEqual(before.annotations);
    const line = Graph.fromJSON(before as any).getAnnotation('line') as LineAnnotation;
    expect([line.from, line.to, line.label, line.mark]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('round-trips from, to, label and mark', () => {
    const doc = oldGraph();
    doc.annotations[1] = { ...doc.annotations[1], from: 'note', to: 'blend1', label: 'maybe this', mark: 'picked' } as any;
    const once = Graph.fromJSON(doc as any).toJSON();
    expect(once.annotations[1]).toMatchObject({ from: 'note', to: 'blend1', label: 'maybe this', mark: 'picked' });
    expect(Graph.fromJSON(once).toJSON().annotations).toEqual(once.annotations);
  });

  it('defaults the mark to open and does not write it', () => {
    const doc = oldGraph();
    doc.annotations[1] = { ...doc.annotations[1], label: 'x', mark: 'open' } as any;
    const graph = Graph.fromJSON(doc as any);
    const line = graph.getAnnotation('line') as LineAnnotation;
    expect(line.mark).toBeUndefined();
    expect(linkMark(line)).toBe('open');
    expect(graph.toJSON().annotations[1]).not.toHaveProperty('mark');
  });

  it('drops an unknown mark and empty or non-string ids', () => {
    expect(pickLink({ from: '', to: 7, label: '', mark: 'maybe' })).toEqual({});
    expect(linkMark({ mark: 'maybe' })).toBe('open');
    expect(pickLink({ from: 'a', to: 'b', label: 'l', mark: 'dropped', endPosition: [1, 2] }))
      .toEqual({ from: 'a', to: 'b', label: 'l', mark: 'dropped' });
  });

  it('keeps Link fields added through addAnnotation', () => {
    const graph = new Graph();
    graph.addAnnotation({ id: 'l', type: 'line', position: { x: 0, y: 0 }, from: 'a', mark: 'dropped' });
    expect(graph.toJSON().annotations[0]).toMatchObject({ id: 'l', type: 'Line', from: 'a', mark: 'dropped' });
  });

  it('re-points a pasted link at a copied element and keeps it on one that was not copied', async () => {
    const graph = new Graph();
    graph.addAnnotation({ id: 'note', type: 'Text', position: { x: 0, y: 0 }, content: 'n' });
    graph.addAnnotation({ id: 'line', type: 'Line', position: { x: 0, y: 0 }, from: 'note', to: 'elsewhere', label: 'why' });
    const copied = graph.toJSON().annotations;
    await pasteClipboardData({ graph, studioGraph: graph, currentNetwork: null, addChildToNetwork: () => {} } as any, { annotations: copied });
    const lines = graph.annotations.filter((a) => a.type === 'Line' && a.id !== 'line') as LineAnnotation[];
    const notes = graph.annotations.filter((a) => a.type === 'Text' && a.id !== 'note');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ from: notes[0]!.id, to: 'elsewhere', label: 'why' });
  });

  it('keeps the canvas mirror the same shape as the contract', () => {
    expectTypeOf<LineLink>().toEqualTypeOf<CascadeDocumentLink>();
  });
});

describe('Link ends on the canvas', () => {
  const boxes = elementBoxes(
    [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 400, y: 0 }],
    [{ id: 'note', type: 'Text', position: { x: 0, y: 300 }, size: { width: 100, height: 40 } }],
    { width: 120, height: 80 },
  );

  it('draws its own geometry when from and to are unset or not on this level', () => {
    const line = { position: { x: 1, y: 2 }, endPosition: { x: 3, y: 4 } };
    expect(linkEnds(line, boxes)).toEqual({ start: { x: 1, y: 2 }, end: { x: 3, y: 4 } });
    expect(linkEnds({ ...line, from: 'gone', to: 'gone' }, boxes)).toEqual({ start: { x: 1, y: 2 }, end: { x: 3, y: 4 } });
  });

  it('attaches each linked end to its element edge, facing the other end', () => {
    const { start, end } = linkEnds({ position: { x: 0, y: 0 }, from: 'a', to: 'b' }, boxes);
    expect(start).toEqual({ x: 120, y: 40 });
    expect(end).toEqual({ x: 400, y: 40 });
  });

  it('follows an element that moves, and mixes a linked end with a drawn one', () => {
    const moved = elementBoxes([{ id: 'a', x: 0, y: 500 }], [], { width: 120, height: 80 });
    const { start, end } = linkEnds({ position: { x: 0, y: 0 }, endPosition: { x: 60, y: 0 }, from: 'a' }, moved);
    expect(start).toEqual({ x: 60, y: 500 });
    expect(end).toEqual({ x: 60, y: 0 });
  });

  it('links to annotations too, and ignores a line linked to itself', () => {
    const { end } = linkEnds({ position: { x: 50, y: 0 }, to: 'note' }, boxes);
    expect(end).toEqual({ x: 50, y: 300 });
    expect(linkEnds({ id: 'self', position: { x: 1, y: 1 }, from: 'self' }, new Map([['self', { x: 0, y: 0, width: 9, height: 9 }]])).start)
      .toEqual({ x: 1, y: 1 });
  });

  it('uses the centre when the other end is inside the box', () => {
    expect(edgeToward({ x: 0, y: 0, width: 10, height: 10 }, { x: 6, y: 6 })).toEqual({ x: 5, y: 5 });
  });

  it('gives each mark a distinct style, with open the plain line of old graphs', () => {
    const styles = (['open', 'picked', 'dropped'] as const).map((mark) => linkMarkStyle(mark));
    expect(new Set(styles.map((s) => JSON.stringify(s))).size).toBe(3);
    expect(linkMarkStyle(undefined)).toEqual({ mark: 'open', widthBoost: 0, opacity: 1 });
  });
});
