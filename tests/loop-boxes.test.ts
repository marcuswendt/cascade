/**
 * How a loop box is scheduled in Studio: it cooks its contents, so they go
 * stale, sort, fail and settle with it. The loop itself is a stand-in here;
 * `studio-loop.test.ts` runs the real one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphValidator } from '@/engine/GraphValidator';
import { Graph } from '@/nodes/Graph';
import { LoopCook, LoopMemberError, loopMembers, loopOwner } from '@/nodes/loopBoxes';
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

describe('loop blocks wired on the canvas', () => {
  let graph: Graph;
  let cooks: string[];

  const make = (id: string, module = 'project.test', inputs = ['value']): Node => {
    const node = new Node(id, 'Test', graph);
    (node as unknown as { modulePath: string }).modulePath = module;
    graph.addElement(node);
    for (const name of inputs) node.in<number>(name, 0);
    node.out<number>('value');
    node.setFunction((self: Node) => {
      cooks.push(self.id);
      self.out<number>('value').setValue(Number(self.in<number>(inputs[0], 0).value ?? 0) + 1);
    });
    return node;
  };
  /** The Loop End reads what its body does, which is enough to see what reached it. */
  const makeEnd = (id: string): Node => {
    const end = make(id, 'cascade.geo.LoopEnd', ['value', 'loop', 'passes']);
    end.setFunction((self: Node) => {
      cooks.push(self.id);
      const members = new Map(loopMembers(self).map(member => [member, { value: Number(member.in<number>('value', 0).value ?? 0) * 10 }]));
      self.out<number>('value').setValue([...members.values()].reduce((sum, each) => sum + each.value, 0));
      return new LoopCook(members);
    });
    return end;
  };
  const wire = (from: Node, to: Node, input = 'value') => graph.connect(from.out<number>('value'), to.in<number>(input, 0));
  const unwire = (from: Node, to: Node) => graph.disconnect(graph.connections.find(each => each.from.nodeId === from.id && each.to.nodeId === to.id)!.id);
  const ids = (nodes: Iterable<Node>) => [...nodes].map(node => node.id).sort();
  const sort = () => GraphValidator.topologicalSort(graph);
  const box = (id: string, container: 'feedback' | 'subnet'): Node => {
    const node = make(id);
    node.declaredContainer = container;
    return node;
  };

  let source: Node, start: Node, piece: Node, body: Node, end: Node, after: Node;
  let steps: Record<string, () => unknown>;

  beforeEach(() => {
    graph = new Graph();
    cooks = [];
    source = make('source');
    start = make('start', 'cascade.geo.Loop');
    piece = make('piece', 'cascade.geo.LoopPiece', ['loop']);
    body = make('body');
    end = makeEnd('end');
    after = make('after');
    steps = {
      feed: () => wire(source, start),
      piece: () => wire(start, piece, 'loop'),
      pair: () => wire(start, end, 'loop'),
      body: () => wire(piece, body),
      result: () => wire(body, end),
      after: () => wire(end, after),
    };
  });
  const wireAll = () => { for (const step of Object.values(steps)) step(); };

  it.each([
    ['feed', 'piece', 'pair', 'body', 'result', 'after'],
    ['after', 'result', 'body', 'pair', 'piece', 'feed'],
    ['result', 'body', 'piece', 'pair', 'after', 'feed'],
    ['pair', 'result', 'after', 'body', 'feed', 'piece'],
    ['body', 'result', 'pair', 'feed', 'after', 'piece'],
  ])('comes to the same block wired %s, %s, %s, %s, %s, %s', async (...order) => {
    for (const step of order) {
      steps[step]();
      expect(() => sort()).not.toThrow();
      await graph.execute();
      await graph.scheduler.whenIdle();
    }
    expect(ids(loopMembers(end))).toEqual(['body', 'piece', 'start']);
    expect([start, piece, body].map(node => loopOwner(node))).toEqual([end, end, end]);
    expect([source, end, after].map(node => loopOwner(node))).toEqual([null, null, null]);
    expect(graph.loopBlocks!.faults.size).toBe(0);
    expect(graph.nodes.every(node => node.cookState === 'clean' && !node.isDirty)).toBe(true);

    cooks.length = 0;
    body.markDirty();
    await graph.scheduler.flush();
    // The stand-in's sum can move, which cooks its reader; nothing in the block cooks itself.
    expect(cooks.filter(id => id !== 'after')).toEqual(['end']);
  });

  it('cooks the block once, after what it reads and before what reads it', async () => {
    wireAll();
    await graph.execute();
    await graph.scheduler.whenIdle();
    cooks.length = 0;
    source.in<number>('value', 0).value = 4;
    source.markDirty();
    await graph.scheduler.flush();
    expect(cooks).toEqual(['source', 'end', 'after']);
    const order = sort();
    expect(order).toHaveLength(graph.nodes.length);
    expect(order.indexOf('source')).toBeLessThan(order.indexOf('start'));
    expect(order.indexOf('body')).toBeLessThan(order.indexOf('end'));
    expect(order.indexOf('end')).toBeLessThan(order.indexOf('after'));
  });

  it('makes a chain stale when it joins the block, and again when it leaves', async () => {
    wireAll();
    const tail = make('tail');
    const last = make('last');
    wire(tail, last);
    await graph.execute();
    await graph.scheduler.whenIdle();

    wire(body, tail);
    expect([tail, last].map(node => loopOwner(node))).toEqual([end, end]);
    expect([tail, last, end].map(node => node.cookState)).toEqual(['stale', 'stale', 'stale']);
    await graph.scheduler.flush();

    cooks.length = 0;
    unwire(body, tail);
    expect([tail, last].map(node => loopOwner(node))).toEqual([null, null]);
    await graph.scheduler.flush();
    expect(cooks.filter(id => id !== 'after').sort()).toEqual(['end', 'last', 'tail']);
  });

  it('gives the nodes back when the Loop End is removed, and keeps them through a rename', async () => {
    wireAll();
    await graph.execute();
    await graph.scheduler.whenIdle();
    cooks.length = 0;
    graph.renameElement('body', 'middle');
    graph.renameElement('end', 'finish');
    await graph.scheduler.flush();
    expect(cooks).toEqual([]);
    expect(ids(loopMembers(end))).toEqual(['middle', 'piece', 'start']);

    graph.removeElement('finish');
    expect([start, piece, body].map(node => loopOwner(node))).toEqual([null, null, null]);
    expect(graph.loopBlocks!.faults.get(start)).toMatch(/no Loop End/);
    // The Loop says it has no end, and what it feeds waits for it.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await graph.scheduler.flush();
    logged.mockRestore();
    expect(cooks).toEqual(['after']);
    expect(start.error?.message).toMatch(/no Loop End/);
    expect([piece, body].map(node => [node.cookState, node.error])).toEqual([['stale', null], ['stale', null]]);
  });

  it('refuses a cycle through the block and one inside it, but not a new last node', () => {
    wireAll();
    const second = make('second');
    wire(piece, second);
    const valid = (from: Node, to: Node) => graph.validateConnection(from.out('value'), to.in('value', 0)).valid;
    expect(valid(after, source)).toBe(false);
    expect(valid(end, start)).toBe(false);
    expect(valid(body, piece)).toBe(false);
    wire(body, second);
    expect(valid(second, body)).toBe(false);
    expect(valid(second, end)).toBe(true);
    wire(second, end);
    expect(graph.connections.some(each => each.from.nodeId === 'body' && each.to.nodeId === 'end')).toBe(false);
    expect(ids(loopMembers(end))).toEqual(['body', 'piece', 'second', 'start']);
  });

  it('says on the Loop End that its result comes back into the block, however far round, and still sorts', () => {
    wireAll();
    const mix = make('mix', 'project.test', ['value', 'other']);
    wire(after, mix, 'other');
    wire(piece, mix);
    expect(graph.loopBlocks!.faults.get(end)).toMatch(/^mix reads both the inside of block end and its result/);
    expect(loopOwner(body)).toBeNull();
    expect(sort()).toHaveLength(graph.nodes.length);
    unwire(after, mix);
    expect(loopOwner(body)).toBe(end);
  });

  it('holds a block in a block, a subnet in a block and a block in a box', () => {
    wireAll();
    const inner = make('inner', 'cascade.geo.Loop');
    const innerPiece = make('innerPiece', 'cascade.geo.LoopPiece', ['loop']);
    const innerEnd = makeEnd('innerEnd');
    const net = box('net', 'subnet');
    const child = make('child');
    graph.reparentElement(child, net);
    wire(body, inner);
    wire(inner, innerPiece, 'loop');
    wire(inner, innerEnd, 'loop');
    wire(innerPiece, net);
    wire(net, innerEnd);
    wire(innerEnd, end);
    expect(ids(loopMembers(innerEnd))).toEqual(['child', 'inner', 'innerPiece', 'net']);
    expect(ids(loopMembers(end))).toEqual(['body', 'child', 'inner', 'innerEnd', 'innerPiece', 'net', 'piece', 'start']);
    expect(loopOwner(child)).toBe(end);
    expect(sort()).toHaveLength(graph.nodes.length);

    const outer = box('outer', 'feedback');
    for (const node of [start, piece, body, end, inner, innerPiece, innerEnd, net]) graph.reparentElement(node, outer);
    expect(graph.loopBlocks!.faults.size).toBe(0);
    expect([child, end].map(node => loopOwner(node))).toEqual([outer, outer]);
    expect(ids(loopMembers(outer))).toHaveLength(9);
    expect(sort()).toHaveLength(graph.nodes.length);
  });
});
