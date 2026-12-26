/**
 * How a loop box is scheduled in Studio: it cooks its contents, so they go
 * stale, sort, fail and settle with it. The loop itself is a stand-in here;
 * `studio-loop.test.ts` runs the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphValidator } from '@/engine/GraphValidator';
import { Graph } from '@/nodes/Graph';
import { LoopCook, LoopMemberError, loopOwner } from '@/nodes/loopBoxes';
import { Node } from '@/nodes/Node';

describe('loop boxes in the scheduler', () => {
  let graph: Graph;
  let cooks: string[];

  const make = (id: string, parent?: Node): Node => {
    const node = new Node(id, 'Test', graph);
    graph.addElement(node);
    if (parent) graph.reparentElement(node, parent);
    node.in<number>('value', 0);
    node.out<number>('value');
    node.setFunction((self: Node) => {
      cooks.push(self.id);
      self.out<number>('value').setValue(Number(self.in<number>('value', 0).value ?? 0) + 1);
    });
    return node;
  };
  const wire = (from: Node, to: Node) => graph.connect(from.out<number>('value'), to.in<number>('value', 0));
  const value = (node: Node) => node.out<number>('value').value;

  /** Adds up what its contents read, which is enough to see what reached it. */
  const makeBox = (id: string, parent?: Node): Node => {
    const box = make(id, parent);
    box.declaredContainer = 'feedback';
    box.setFunction((self: Node) => {
      cooks.push(self.id);
      const members = new Map(self.children().map(child => [child, { value: Number(child.in<number>('value', 0).value ?? 0) * 10 }]));
      self.out<number>('value').setValue([...members.values()].reduce((sum, each) => sum + each.value, 0));
      return new LoopCook(members);
    });
    return box;
  };

  let source: Node, box: Node, inner: Node, after: Node, reader: Node;

  beforeEach(async () => {
    graph = new Graph();
    cooks = [];
    source = make('source');
    box = makeBox('box');
    inner = make('inner', box);
    after = make('after');
    reader = make('reader');
    wire(source, inner);
    wire(box, after);
    wire(inner, reader);
    await graph.execute();
  });

  it('cooks the box once, after what its contents read and before what reads them', () => {
    expect(cooks[0]).toBe('source');
    expect(cooks[1]).toBe('box');
    expect([...cooks].sort()).toEqual(['after', 'box', 'reader', 'source']);
    expect(value(inner)).toBe(10);
    expect(value(reader)).toBe(11);
    expect(value(after)).toBe(11);
    expect(graph.nodes.every(node => node.cookState === 'clean' && !node.isDirty)).toBe(true);
  });

  it('names the outermost box as the owner, through a nested box', () => {
    const nested = makeBox('nested', box);
    const deep = make('deep', nested);
    expect(loopOwner(deep)).toBe(box);
    expect(loopOwner(nested)).toBe(box);
    expect(loopOwner(box)).toBeNull();
    expect(loopOwner(source)).toBeNull();
  });

  it('recooks the box and its readers when a node inside it is edited', async () => {
    cooks.length = 0;
    inner.markDirty();
    expect(box.cookState).toBe('stale');
    expect(reader.cookState).toBe('stale');
    await graph.scheduler.flush();
    // The box gave the same values, so its readers are cut off.
    expect(cooks).toEqual(['box']);
  });

  it('recooks the box when a value wired into its contents changes', async () => {
    source.in<number>('value', 0).value = 4;
    cooks.length = 0;
    source.markDirty();
    await graph.scheduler.flush();
    expect(cooks.slice(0, 2)).toEqual(['source', 'box']);
    expect([...cooks].sort()).toEqual(['after', 'box', 'reader', 'source']);
    expect(value(reader)).toBe(51);
  });

  it('skips the box, and settles its contents, when what they read came back the same', async () => {
    cooks.length = 0;
    source.markDirty();
    await graph.scheduler.flush();
    expect(cooks).toEqual(['source']);
    expect(graph.nodes.every(node => node.cookState === 'clean' && !node.isDirty)).toBe(true);
  });

  it('puts a failure on the node that failed, and does not ask for it again', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const other = make('other', box);
    box.setFunction(() => {
      cooks.push('box');
      throw new LoopMemberError(inner, new Error('no such thing'));
    });
    cooks.length = 0;
    await graph.scheduler.flush();
    quiet.mockRestore();

    expect(cooks).toEqual(['box']);
    expect(inner.error?.message).toBe('no such thing');
    expect(box.error?.message).toBe('inner: no such thing');
    expect(other.error).toBeNull();
    expect([box, inner].every(node => node.hasSettledFailure)).toBe(true);
    expect([other.cookState, other.isDirty]).toEqual(['clean', false]);
    expect(reader.cookState).toBe('stale');
  });

  it('publishes nothing from a cook an edit overtook', async () => {
    let release = () => {};
    const disposed = vi.fn();
    let runs = 0;
    box.setFunction(async (self: Node) => {
      const run = ++runs;
      if (run === 1) await new Promise<void>(resolve => { release = resolve; });
      self.out<number>('value').setValue(run * 100);
      return new LoopCook(new Map([[inner, { value: run }]]), () => disposed(run));
    });
    const seen: unknown[] = [];
    reader.in<number>('value', 0).onChange = next => seen.push(next);

    const flushed = graph.scheduler.flush();
    await vi.waitFor(() => expect(runs).toBe(1));
    inner.markDirty();
    release();
    await flushed;
    await graph.scheduler.whenIdle();

    expect(seen).toEqual([2]);
    expect(value(box)).toBe(200);
    expect(disposed.mock.calls).toEqual([[1], [2]]);
  });

  it('recooks both sides when a node moves out of the box', async () => {
    cooks.length = 0;
    graph.reparentElement(inner, null);
    await graph.scheduler.flush();
    expect(cooks).toContain('box');
    expect(cooks).toContain('inner');
    expect(value(box)).toBe(0);
  });

  it('refuses a cycle that runs through the box, and one inside it', () => {
    const valid = (from: Node, to: Node) =>
      graph.validateConnection(from.out('value'), to.in('value', 0)).valid;
    const second = make('second', box);
    wire(inner, second);

    expect(valid(after, second)).toBe(false);
    expect(valid(reader, box)).toBe(false);
    expect(valid(second, inner)).toBe(false);
    expect(valid(box, second)).toBe(false);
    expect(valid(source, second)).toBe(true);
    expect(valid(second, after)).toBe(true);
  });

  it('sorts contents after what the box waits for, and before the box', () => {
    const order = GraphValidator.topologicalSort(graph);
    const at = (node: Node) => order.indexOf(node.id);
    expect(order).toHaveLength(graph.nodes.length);
    expect(at(source)).toBeLessThan(at(inner));
    expect(at(inner)).toBeLessThan(at(box));
    expect(at(box)).toBeLessThan(at(reader));
  });
});
