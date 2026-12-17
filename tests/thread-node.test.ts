/**
 * `cascade.core.Thread`: In is what a thread is given, Out what it produced.
 * The work happens outside the graph; the node passes the recorded results on,
 * so threads chain (one thread's Out into the next one's In).
 */
import { describe, expect, it } from 'vitest';
import { coreNodeRegistration } from '../packages/runtime/src/builtins/core/index.js';
import { executeThread, threadOut } from '../packages/runtime/src/builtins/core/thread.js';
import { createRuntime } from '../packages/runtime/src/runtime';
import { createNodeRuntimeHost } from '../packages/runtime/src/node';

describe('cascade.core.Thread', () => {
  it('is registered with In and Out', () => {
    const registration = coreNodeRegistration('cascade.core.Thread');
    expect(registration?.definition.label).toBe('Thread');
    const definition = registration!.definition as { inputs: Record<string, { variadic?: boolean }>; outputs: Record<string, unknown>; props: Record<string, unknown> };
    expect(definition.inputs.in?.variadic).toBe(true);
    expect(Object.keys(definition.outputs)).toEqual(['out', 'given', 'thread']);
    expect(Object.keys(definition.props)).toEqual(['thread', 'title', 'out']);
  });

  it('Out is always a list', () => {
    expect(threadOut(undefined)).toEqual([]);
    expect(threadOut(null)).toEqual([]);
    expect(threadOut('one result')).toEqual(['one result']);
    const recorded = ['a', 'b'];
    const out = threadOut(recorded);
    expect(out).toEqual(['a', 'b']);
    expect(out).not.toBe(recorded);
  });

  it('executes onto its outputs, dropping unconnected In entries', () => {
    const seen: Record<string, unknown> = {};
    const outputs = Object.fromEntries(['out', 'given', 'thread'].map((k) => [k, { set: (v: unknown) => { seen[k] = v; } }]));
    executeThread({
      inputs: { in: ['brief', null, 'reference'] },
      props: { thread: 'C-NIKE', title: 'Twist', out: ['board.png'] },
      outputs,
    } as never);
    expect(seen).toEqual({ out: ['board.png'], given: ['brief', 'reference'], thread: 'C-NIKE' });
  });

  it("chains in a run: one thread's Out is the next one's In", async () => {
    const runtime = createRuntime({ host: createNodeRuntimeHost({ modules: { resolve: async () => null } }) });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [
        { id: 'research', module: 'cascade.core.Thread', props: { thread: 'T-1', out: ['refs.md', 'moodboard.png'] } },
        { id: 'notes', module: 'cascade.core.Thread', props: { out: 'brief.md' } },
        { id: 'design', module: 'cascade.core.Thread', props: { thread: 'T-2', title: 'Design' } },
      ],
      connections: [
        { source: { nodeId: 'research', outputName: 'out' }, target: { nodeId: 'design', inputName: 'input_0' } },
        { source: { nodeId: 'notes', outputName: 'out' }, target: { nodeId: 'design', inputName: 'input_1' } },
      ],
    } as never);
    try {
      const result = await graph.run();
      expect(result.diagnostics).toEqual([]);
      expect(graph.getOutput('design', 'given')).toEqual([['refs.md', 'moodboard.png'], ['brief.md']]);
      expect(graph.getOutput('design', 'out')).toEqual([]);
      expect(graph.getOutput('design', 'thread')).toBe('T-2');
      expect(graph.getOutput('research', 'thread')).toBe('T-1');
    } finally {
      await runtime.dispose();
    }
  });
});
