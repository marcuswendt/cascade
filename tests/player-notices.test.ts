// @vitest-environment jsdom
/** What a node says with `context.warn` in an exported page: on its console, once however often it cooks. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startPlayer } from '../src/player/app.js';
import { LocalEngine } from '../src/player/editorEngine.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';

let cooks = 0;
const node = {
  kind: 'definition-v1', moduleId: 'project.Say',
  definition: { apiVersion: 1, runsOn: 'portable', outputs: { value: { kind: 'data', type: 'float' } }, props: { value: { type: 'float', default: 1 } } },
  loadExecute: async () => async (context: any) => {
    cooks += 1;
    context.warn('not lit');
    context.outputs.value.set(context.props.value);
  },
} as unknown as DefinitionNodeRegistration;
const options = { document: { version: '0.2', nodes: [{ id: 'one', module: 'project.Say' }, { id: 'two', module: 'project.Say' }], connections: [] } as never, registrations: [node], assets: {} };
const LINES = [['one: not lit'], ['two: not lit']];

afterEach(() => { vi.restoreAllMocks(); });

describe('notices in an exported page', () => {
  it('are on the console once in the player, and not shown as its error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = document.createElement('main');
    const player = await startPlayer({ ...options, root });
    cooks = 0;
    await player.setProp('one', 'value', 2);
    await player.setProp('one', 'value', 3);
    expect(cooks).toBe(2);
    expect(warn.mock.calls).toEqual(LINES);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('');
    await player.dispose();
  });

  it("are on the console once in an exported editor's engine, and not among a run's messages", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = await LocalEngine.create(options);
    cooks = 0;
    for (const value of [2, 3]) {
      await engine.setProps([['one', 'value', value]]);
      expect(await engine.run({ reuse: true })).toEqual({ status: 'completed', messages: [] });
    }
    expect(cooks).toBeGreaterThan(1);
    expect(warn.mock.calls).toEqual(LINES);
    await engine.dispose();
  });
});
