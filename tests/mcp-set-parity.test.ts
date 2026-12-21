/**
 * MCP `set` reads a value the way `cascade set` does.
 *
 * Reported by the 113 Spring butterflies work: a JSON-in-a-string parameter
 * (line-flower-spec's `answers`, a palette) set through MCP was stored wrong
 * while the same value through the CLI was right. The CLI reads its operand
 * as text by declared type; MCP handed the value over raw, so a JSON array or
 * object on a `string` slot went through `String()` ("a,b", "[object Object]")
 * and a quoted string kept its quotes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpContext, handle } from '@/cli/mcp';
import { runGraphCommand } from '@/cli/graphCommands';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-mcp-set-')));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'nodes', 'Spec'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Spec', 'index.ts'), `
export const definition = {
  apiVersion: 1, runsOn: 'portable',
  outputs: { out: { kind: 'data', type: 'string' } },
  props: {
    answers: { type: 'string', default: '[]' },
    weight: { type: 'float', default: 1 },
  },
} as const;
export async function execute(context) { context.outputs.out.set(context.props.answers); }
`);
  for (const name of ['mcp.cascade', 'cli.cascade']) {
    fs.writeFileSync(path.join(root, name), JSON.stringify({ version: '0.2', nodes: [{ id: 'spec', module: 'project.Spec' }], connections: [] }));
  }
  return root;
}

async function mcpSet(root: string, target: string, value: unknown) {
  const response = await handle({ method: 'tools/call', params: { name: 'set', arguments: { graph: 'mcp.cascade', target, value } } },
    createMcpContext(root), 'test') as { result: { structuredContent: { ok: boolean; error?: unknown } } };
  return response.result.structuredContent;
}

const stored = (root: string, graph: string, prop: string) =>
  JSON.parse(fs.readFileSync(path.join(root, graph), 'utf8')).nodes[0].props?.[prop];

describe('MCP set parses values as the CLI does', () => {
  const cases: [string, string, string][] = [
    ['JSON array text on a string param', 'answers', '[{"category":"career","weight":2}]'],
    ['quoted JSON text on a string param', 'answers', '"[\\"self-image\\"]"'],
    ['number text on a float param', 'weight', '0.25'],
  ];
  for (const [label, prop, text] of cases) {
    it(label, async () => {
      const root = project();
      const viaMcp = await mcpSet(root, `spec.${prop}`, text);
      expect(viaMcp.ok, JSON.stringify(viaMcp)).toBe(true);
      await runGraphCommand(['set', path.join(root, 'cli.cascade'), `spec.${prop}`, text], { json: false });
      expect(stored(root, 'mcp.cascade', prop)).toEqual(stored(root, 'cli.cascade', prop));
    });
  }

  it('stores a JSON value on a string param as its JSON text', async () => {
    const root = project();
    const answers = [{ category: 'career', weight: 2 }, { category: 'body', weight: 1 }];
    expect((await mcpSet(root, 'spec.answers', answers)).ok).toBe(true);
    expect(stored(root, 'mcp.cascade', 'answers')).toBe(JSON.stringify(answers));
    expect((await mcpSet(root, 'spec.answers', { a: 1 })).ok).toBe(true);
    expect(stored(root, 'mcp.cascade', 'answers')).toBe('{"a":1}');
  });
});
