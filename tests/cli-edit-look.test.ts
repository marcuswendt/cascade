/** `cascade edit --look`: edit, cook the named nodes, one small labelled sheet, a short report. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runGraphCommand } from '../src/cli/graphCommands.js';
import { MAX_SHEET_BYTES, lookLines, writeSmallSheet } from '../src/cli/editLook.js';

afterEach(() => { process.exitCode = undefined; vi.restoreAllMocks(); });

const add = (id: string, module: string, set: Record<string, unknown> = {}) => ({ op: 'node.add', module, id, set });

describe('cascade edit --look', () => {
  it('saves the batch, sheets the images, names a node that made none, and stays short', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-edit-look-'));
    const file = path.join(dir, 'g.cascade');
    const ops = path.join(dir, 'ops.json');
    await fs.writeFile(path.join(dir, 'cascade.json'), '{ "name": "t" }');
    await fs.writeFile(file, JSON.stringify({ version: '0.2', metadata: { name: 'g' }, nodes: [] }));
    await fs.writeFile(ops, JSON.stringify([add('noise', 'cascade.image.Noise'), add('ramp', 'cascade.image.Ramp'), add('box', 'cascade.geo.Box')]));

    // An unknown id is refused before anything is saved.
    const before = await fs.readFile(file, 'utf8');
    await expect(runGraphCommand(['edit', file, ops, '--look', 'nosie'], { json: false })).rejects.toThrow(/No node "nosie".*noise/);
    expect(await fs.readFile(file, 'utf8')).toBe(before);

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await runGraphCommand(['edit', file, ops, '--look', 'noise,ramp,box'], { json: false }) as any;
    const printed = log.mock.calls.map(([line]) => String(line));
    expect(JSON.parse(await fs.readFile(file, 'utf8')).nodes).toHaveLength(3);
    expect(result.cooked).toEqual(['noise', 'ramp']);
    expect(printed.length).toBeLessThanOrEqual(5);
    expect(printed[0]).toContain(result.sheet.file);
    expect(printed.join('\n')).toMatch(/error: box: made no image/);
    expect(process.exitCode).toBe(1);
    const bytes = await fs.readFile(result.sheet.file);
    expect(bytes.length).toBeLessThanOrEqual(MAX_SHEET_BYTES);
    expect((await sharp(bytes).metadata()).format).toBe('jpeg');

    // A failure upstream names the node that broke, not the one looked at.
    await fs.mkdir(path.join(dir, 'nodes', 'Broken'), { recursive: true });
    await fs.writeFile(path.join(dir, 'nodes', 'Broken', 'index.ts'), `export const definition = { apiVersion: 1, label: 'Broken', description: 'Throws.', runsOn: 'portable', capabilities: [], inputs: {}, props: {}, outputs: { image: { kind: 'data', type: 'image' } } };
export async function execute() { throw new Error('pigment missing'); }`);
    await fs.writeFile(ops, JSON.stringify([add('bad', 'project.Broken'), add('soft', 'cascade.image.Blur'), { op: 'connect', from: 'bad.image', to: 'soft.image' }]));
    log.mockClear();
    const failed = await runGraphCommand(['edit', file, ops, '--look', 'soft,noise'], { json: false }) as any;
    expect(failed.errors).toEqual([{ node: 'bad', looked: ['soft'], message: 'pigment missing' }]);
    expect(failed.cooked).toEqual(['noise']);
    expect(log.mock.calls.flat().join('\n')).toContain('error: bad (needed by soft): pigment missing');

    // No operations: only cook and look.
    process.exitCode = undefined;
    const again = await runGraphCommand(['edit', file, '--look', 'ramp'], { json: false }) as any;
    expect(again).toMatchObject({ changed: false, operations: 0, cooked: ['ramp'], errors: [] });
    expect(process.exitCode).toBeUndefined();
  }, 60_000);

  it('shrinks the worst case, per-pixel noise, until it fits', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-edit-look-'));
    const file = path.join(dir, 'noise.png');
    let seed = 1;
    const data = Buffer.from(Array.from({ length: 700 * 700 * 3 }, () => (seed = (seed * 48271) % 2147483647) & 255));
    await sharp(data, { raw: { width: 700, height: 700, channels: 3 } }).png().toFile(file);
    const sheet = await writeSmallSheet(['a', 'b', 'c', 'd'].map((label) => ({ file, label })), path.join(dir, 'out.jpg'));
    expect((await fs.stat(sheet.file)).size).toBeLessThanOrEqual(MAX_SHEET_BYTES);
  }, 60_000);

  it('reports many problems in five lines, errors first', () => {
    const lines = lookLines({ file: 'g', changed: true, operations: 2, cookMs: 10, cooked: [], errors: ['a', 'b', 'c'].map((id) => ({ node: id, looked: [id], message: 'broke\nbadly' })) }, ['w']);
    expect(lines).toHaveLength(5);
    expect(lines[2]).toBe('error: a: broke | badly');
    expect(lines[4]).toMatch(/2 more/);
  });
});
