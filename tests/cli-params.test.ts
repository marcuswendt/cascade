/** `cascade params`: a graph's parameters as data, in chain order, without cooking. */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { paramsOf } from '../src/cli/viewCommands.js';

const node = (id: string, module: string, props: Record<string, unknown> = {}) => ({ id, module, position: { x: 0, y: 0 }, props });

describe('paramsOf', () => {
  it('lists nodes source to output, published parameters with values, and cuts long text', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-params-'));
    const file = path.join(dir, 'g.cascade');
    await fs.writeFile(file, JSON.stringify({
      version: '0.2',
      metadata: { name: 'Params' },
      // File order is deliberately not chain order.
      nodes: [node('c', 'cascade.test.C', { note: 'x'.repeat(300) }), node('b', 'cascade.test.B', { amount: 0.5 }), node('a', 'cascade.test.A', { seed: 7 })],
      connections: [
        { source: { nodeId: 'a', outputName: 'out' }, target: { nodeId: 'b', inputName: 'in' } },
        { source: { nodeId: 'b', outputName: 'out' }, target: { nodeId: 'c', inputName: 'in' } },
      ],
      editor: { id: 'g', parameters: [{ id: 'amount', node: 'b', prop: 'amount', label: 'Amount', group: 'Look' }] },
    }));
    const result = await paramsOf(file);
    expect(result.name).toBe('Params');
    expect(result.chain.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    expect(result.published).toEqual([{ id: 'amount', label: 'Amount', group: 'Look', node: 'b', prop: 'amount', value: 0.5 }]);
    expect(String(result.chain[2].props.note).length).toBeLessThan(130);
    expect(result.truncated).toBe(false);
  });
});
