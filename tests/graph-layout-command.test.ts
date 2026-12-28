/** `cascade graph layout`, the layout score in `cascade check`, and the warning after an edit that worsens it. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GraphEditOperation } from '../packages/runtime/src/edit/index.js';
import { applyEdits, runGraphCommand } from '../src/cli/graphCommands.js';
import { serializeGraph } from '../src/cli/graphFile.js';
import { captureEnvelope } from '../src/cli/jsonEnvelope.js';
import { layoutWarning } from '../src/cli/layoutReport.js';
import { createMcpContext, handle } from '../src/cli/mcp.js';
import { runCommand } from '../src/cli/runCommand.js';
import { tangledGraph } from './fixtures/tangled-graph.js';

type Node = { id: string; position: [number, number]; [key: string]: unknown };
type Data = Record<string, any>;

const node = (id: string, module: string, x: number, y: number): Node => ({ id, module: `cascade.geo.${module}`, position: [x, y], source: 'stdlib' });
const wire = (from: string, to: string) => [[from, 0, 'geometry'], [to, 0, 'geometry']];

/** Two chains side by side; `crossed` swaps the lower nodes so their wires cross. */
const chains = (crossed: boolean) => ({
  version: '0.2',
  metadata: { name: 'Chains' },
  nodes: [
    node('a', 'Circle', 0, 0), node('b', 'Circle', 400, 0),
    node('c', 'Transform', crossed ? 400 : 0, 240), node('d', 'Transform', crossed ? 0 : 400, 240),
  ],
  connections: [wire('a', 'c'), wire('b', 'd')],
});

let directory: string;
let file: string;
const write = (document: unknown) => fs.writeFile(file, serializeGraph(document, { name: 'studio', asciiOnly: false, trailingNewline: true }));
const read = async (): Promise<Data> => JSON.parse(await fs.readFile(file, 'utf8'));
const envelope = async (command: () => Promise<unknown>) => await captureEnvelope(command) as { ok: boolean; data: Data; warnings: string[]; error?: { message: string } };
const layout = (...options: string[]) => envelope(() => runGraphCommand(['graph', 'layout', file, ...options], { json: true }));
const edit = (...operations: GraphEditOperation[]) => envelope(() => applyEdits(file, operations, { json: true }));

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-layout-'));
  file = path.join(directory, 'index.cascade');
  await write(chains(true));
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

describe('cascade graph layout', () => {
  it('uncrosses the wires and changes positions only', async () => {
    const before = await read();
    const { ok, data, warnings } = await layout();
    expect({ ok, warnings }).toEqual({ ok: true, warnings: [] });
    expect(data.results[0]).toMatchObject({ op: 'layout', levels: [null], before: { crossings: 1 }, after: { crossings: 0, cost: 0 } });
    expect(data.results[0].moved.length).toBeGreaterThan(0);
    const still = (document: Data) => ({ ...document, nodes: document.nodes.map(({ position: _position, ...rest }: Node) => rest) });
    expect(still(await read())).toEqual(still(before));
    expect((await layout()).data).toMatchObject({ changed: false, results: [{ moved: [] }] });
  });

  it('writes nothing on a dry run, and leaves pinned nodes where they are', async () => {
    const before = await fs.readFile(file, 'utf8');
    expect((await layout('--dry-run')).data).toMatchObject({ dryRun: true, results: [{ after: { crossings: 0 } }] });
    expect(await fs.readFile(file, 'utf8')).toBe(before);
    await layout('--pin', 'a,c', '--pin', 'b');
    const at = Object.fromEntries((await read()).nodes.map(({ id, position }: Node) => [id, position]));
    expect(at).toMatchObject({ a: [0, 0], b: [400, 0], c: [400, 240] });
  });

  it('refuses an unknown pin or subnet', async () => {
    expect((await layout('--pin', 'nobody')).error?.message).toContain('nobody');
    expect((await layout('--in', 'a')).error?.message).toContain('a is not a subnet');
  });

  it('is the MCP tool graph_layout', async () => {
    const response = await handle(
      { method: 'tools/call', params: { name: 'graph_layout', arguments: { graph: 'index.cascade', pinned: ['a'] } } }, createMcpContext(directory), 'test',
    ) as { result: { content: { text: string }[] } };
    expect(JSON.parse(response.result.content[0]!.text)).toMatchObject({ ok: true, data: { changed: true, results: [{ op: 'layout', after: { crossings: 0 } }] } });
    expect((await read()).nodes[0].position).toEqual([0, 0]);
  });
});

describe('the warning after an edit', () => {
  const swap: GraphEditOperation[] = [
    { op: 'node.move', nodes: ['c'], position: { x: 400, y: 240 } },
    { op: 'node.move', nodes: ['d'], position: { x: 0, y: 240 } },
  ];

  it('names what got worse, and saves the edit', async () => {
    await write(chains(false));
    const { ok, data, warnings } = await edit(...swap);
    expect({ ok, changed: data.changed }).toEqual({ ok: true, changed: true });
    expect(warnings).toEqual([expect.stringMatching(/harder to read: 1 wire crossing \(was 0\).*cascade graph layout/)]);
  });

  it('is silent when the batch ends with a layout, when nothing got worse, and for a parameter', async () => {
    await write(chains(false));
    expect((await edit(...swap, { op: 'layout' })).warnings).toEqual([]);
    await write(chains(true));
    expect((await edit({ op: 'node.move', nodes: ['a', 'b', 'c', 'd'], position: { x: 40, y: 40 } })).warnings).toEqual([]);
    expect((await edit({ op: 'set', target: 'c.rotate', value: 0.5 })).warnings).toEqual([]);
  });
});

describe('cascade check', () => {
  it('scores the layout without failing, as data and as a line', async () => {
    const { ok, data } = await envelope(() => runCommand(['check', file, '--json']));
    expect(ok).toBe(true);
    expect(data.output).toEqual(['Static check passed!', 'Layout: cost 8: 1 wire crossing, 2 nodes just off a row or column']);
    expect(data.layout).toMatchObject({ cost: 8, crossings: 1, levels: [{ level: null, cost: 8, crossings: ['a->c x b->d'] }] });

    await layout();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runCommand(['check', file]);
    const lines = log.mock.calls.flat();
    log.mockRestore();
    expect(lines).toEqual(['Static check passed!', 'Layout: clean']);
  });

  // Comparing every pair of its wires took over a minute, far past this test's time limit.
  it('says a level is too big to score rather than comparing all its wires', async () => {
    await write(tangledGraph(8_000));
    const { ok, data } = await envelope(() => runCommand(['check', file, '--json']));
    expect(ok).toBe(true);
    expect(data.output).toEqual(['Static check passed!', 'Layout: not scored, too big: the top level']);
    expect(data.layout).toMatchObject({ unscored: [null], levels: [] });
  });

  it('does not warn about a level an edit made small enough to score', () => {
    const counts = { cost: 0, wires: 0, crossings: 0, behindBox: 0, captionHits: 0, ownCaptionHits: 0, overlaps: 0, upward: 0, misaligned: 0 };
    const scored = { ...counts, cost: 60, crossings: 10 };
    expect(layoutWarning({ ...counts, unscored: [null] }, scored, file)).toBeNull();
    expect(layoutWarning({ ...counts, unscored: ['deep'] }, { ...scored, unscored: ['deep'] }, file)).toContain('10 wire crossings (was 0)');
  });
});
