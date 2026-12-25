/** Annotations and node colour through the edit layer, the CLI and Studio's load and save. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Graph } from '@/nodes/Graph';
import { serializeGraph } from '../src/cli/graphFile.js';
import { applyEdits, runGraphCommand } from '../src/cli/graphCommands.js';
import type { GraphEditOperation, GraphRead } from '../packages/runtime/src/edit/index.js';

const STUDIO = { name: 'studio', asciiOnly: false, trailingNewline: true } as const;
let directory: string;
let file: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-annotations-'));
  file = path.join(directory, 'index.cascade');
  await fs.writeFile(file, serializeGraph({
    version: '0.2',
    metadata: { name: 'Fixture' },
    nodes: [
      { id: 'circle', module: 'cascade.geo.Circle', position: [40, 40], source: 'stdlib' },
      { id: 'transform', module: 'cascade.geo.Transform', position: [40, 230], source: 'stdlib' },
    ],
  }, STUDIO));
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

const text = () => fs.readFile(file, 'utf8');
const edit = (...operations: GraphEditOperation[]) => applyEdits(file, operations, { json: true });
const cli = (...args: string[]) => runGraphCommand(args, { json: true });
const read = () => cli('graph', 'read', file) as Promise<GraphRead>;

describe('annotations', () => {
  it('add then remove leaves the file byte-identical, for every kind', async () => {
    const before = await text();
    for (const operation of [
      { op: 'annotation.add', kind: 'text', id: 'a', text: 'Title', color: '#fff', fontSize: 32 },
      { op: 'annotation.add', kind: 'sticky', id: 'a', text: 'Runs nightly', size: { width: 200, height: 90 } },
      { op: 'annotation.add', kind: 'frame', id: 'a', text: 'Loop', around: ['circle', 'transform'] },
    ] as GraphEditOperation[]) {
      await edit(operation);
      expect(await text()).not.toBe(before);
      await edit({ op: 'annotation.remove', id: 'a' });
      expect(await text()).toBe(before);
    }
  });

  it('node colour set then cleared leaves the file byte-identical', async () => {
    const before = await text();
    await cli('node', 'color', file, 'circle', 'transform', '--color', '#7a5cff');
    expect((await read()).nodes.map((node) => node.color)).toEqual(['#7a5cff', '#7a5cff']);
    await cli('node', 'color', file, 'circle', 'transform', '--color', 'none');
    expect(await text()).toBe(before);
  });

  it('caption side set then cleared leaves the file byte-identical, and Studio keeps it', async () => {
    const before = await text();
    await cli('node', 'caption', file, 'circle', '--side', 'right');
    expect((await read()).nodes.map((node) => node.captionSide)).toEqual(['right', undefined]);
    const studio = Graph.fromJSON({ version: '0.2', nodes: [{ id: 'a', module: 'project.a', position: [0, 0], captionSide: 'right' }, { id: 'b', module: 'project.b', position: [0, 90] }] });
    expect((studio.toJSON() as { nodes: { captionSide?: string }[] }).nodes.map((node) => node.captionSide)).toEqual(['right', undefined]);
    await expect(cli('node', 'caption', file, 'circle', '--side', 'left')).rejects.toThrow(/below or right/);
    await cli('node', 'caption', file, 'circle', '--side', 'below');
    expect(await text()).toBe(before);
  });

  it('draws a frame around its nodes, and graph read shows it', async () => {
    await cli('annotation', 'add', file, 'frame', 'Loop', '--around', 'circle,transform', '--color', '#2a9d8f');
    const [frame] = (await read()).annotations;
    expect(frame).toMatchObject({ id: 'frame', kind: 'frame', text: 'Loop', color: '#2a9d8f', around: ['circle', 'transform'] });
    expect(frame!.position.x).toBeLessThan(40);
    // The lower node is at y 230 and Studio draws it 62 tall, ports included; then the 24 margin.
    expect(frame!.position.y + Number(frame!.size!.height)).toBe(230 + 62 + 24);
  });

  it('set changes only what it names, and ink follows the paper of a sticky', async () => {
    await cli('annotation', 'add', file, 'sticky', 'Note', '--name', 'note', '--at', '400,0');
    const before = await text();
    await cli('annotation', 'set', file, 'note', '--color', '#102030');
    expect(JSON.parse(await text()).annotations[0]).toMatchObject({ content: 'Note', position: [400, 0], style: { backgroundColor: '#102030', color: '#ffffff' } });
    await cli('annotation', 'set', file, 'note', '--color', 'none');
    expect(await text()).toBe(before);
  });

  it('Studio loads and saves them unchanged', async () => {
    await cli('annotation', 'add', file, 'sticky', 'Note', '--size', '200x90');
    await cli('annotation', 'add', file, 'frame', 'Loop', '--around', 'sticky', '--color', '#2a9d8f');
    const { annotations } = JSON.parse(await text());
    const graph = Graph.fromJSON({ version: '0.2', nodes: [], annotations });
    expect(JSON.parse(JSON.stringify((graph.toJSON() as { annotations: unknown }).annotations))).toEqual(annotations);
  });

  it('refuses bad values with the reason, and leaves the file alone', async () => {
    await cli('annotation', 'add', file, 'frame', 'Loop', '--around', 'circle');
    const before = await text();
    const refused: [string[], RegExp][] = [
      [['annotation', 'add', file, 'text', 'x', '--color', 'reddish'], /not a colour: use hex/],
      [['annotation', 'add', file, 'text', 'x', '--size', 'big'], /--size takes/],
      [['annotation', 'add', file, 'text', 'x', '--size', '0x10'], /size width must be/],
      [['annotation', 'add', file, 'text', 'x', '--font-size', '9000'], /fontSize must be/],
      [['annotation', 'add', file, 'cloud', 'x'], /Unknown annotation kind/],
      [['annotation', 'add', file, 'text', 'x', '--name', 'circle'], /A node with id "circle" already exists/],
      [['annotation', 'add', file, 'frame', 'x'], /needs the nodes to go around/],
      [['annotation', 'add', file, 'frame', 'x', '--around', 'nobody'], /No node "nobody"/],
      [['annotation', 'add', file, 'frame', 'x', '--around', 'circle'], /already in frame frame/],
      [['annotation', 'rm', file, 'circle'], /is a node, not an annotation/],
      [['node', 'color', file, 'circle', '--color', 'blue'], /not a colour/],
      [['node', 'add', file, 'Circle', '--name', 'frame'], /An annotation with id "frame" already exists/],
    ];
    for (const [args, reason] of refused) await expect(cli(...args)).rejects.toThrow(reason);
    expect(await text()).toBe(before);
  });
});
