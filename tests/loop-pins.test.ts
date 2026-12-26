/** A loop cook whose values nobody publishes gives back the pictures it pinned for the view. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { attachedTo, registerDefinitionNodes, texturesOf } from '@/nodes/definition/DefinitionNode';
import { cookLoopBox } from '@/nodes/definition/loopRunner';
import { loopChoices } from '@/nodes/loopShown';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { loop, open, useStudioLibraries, wire, within } from './studioLoopGraphs.js';

// Counts the pins a loop takes and gives back, so a test can say who let go.
const pins = vi.hoisted(() => ({ pinned: 0, released: 0 }));
vi.mock('@/nodes/definition/studioImages', async importOriginal => ({
  ...(await importOriginal<typeof import('@/nodes/definition/studioImages')>()),
  pinStudioImage: (value: unknown) => {
    if (!(value as { path?: unknown } | null | undefined)?.path) return undefined;
    pins.pinned += 1;
    return () => { pins.released += 1; };
  },
}));

useStudioLibraries();
beforeAll(() => {
  registerDefinitionNodes([{
    kind: 'definition-v1', moduleId: 'cascade.viewtest.Picture',
    definition: { apiVersion: 1, runsOn: 'portable', inputs: { value: { kind: 'data', type: 'any', default: 0 } }, outputs: { value: { kind: 'data', type: 'any' } } },
    loadExecute: async () => ({ inputs, outputs: out }: any) => out.value.set({ path: `p${Number(inputs.value)}.png` }),
  } as unknown as DefinitionNodeRegistration]);
});

/** A Feedback of three steps; each step makes a picture from the last. */
const pictures = () => open([
  loop({ initial: 0, steps: 3 }),
  within('previous', 'cascade.core.Previous'),
  within('pic', 'cascade.viewtest.Picture'),
  within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
], [wire('previous', 'value', 'pic', 'value'), wire('pic', 'value', 'out', 'input')]);

describe('a loop cook that is not published', () => {
  it('gives back every picture it pinned when it is disposed', async () => {
    const graph = await pictures();
    const box = graph.getNode('loop')!;
    loopChoices.set(box, 1);
    pins.pinned = 0;
    pins.released = 0;
    const cooked = await cookLoopBox(box, graph as never, attachedTo, null, texturesOf, true);
    expect(pins.pinned).toBeGreaterThan(0);
    cooked.dispose();
    expect(pins.released).toBe(pins.pinned);
    loopChoices.delete(box);
  });

  it('keeps the pictures of a cook that was published', async () => {
    const graph = await pictures();
    const box = graph.getNode('loop')!;
    loopChoices.set(box, 1);
    pins.pinned = 0;
    pins.released = 0;
    const cooked = await cookLoopBox(box, graph as never, attachedTo, null, texturesOf, true);
    expect(pins.pinned).toBeGreaterThan(0);
    cooked.published();
    cooked.dispose();
    expect(pins.released).toBe(0);
    loopChoices.delete(box);
  });
});
