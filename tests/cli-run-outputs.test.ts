/**
 * `cascade run --json` data.outputs: values as plain JSON, buffers and oversized
 * values as references. Also the small CLI helpers added with it: did-you-mean
 * and the missing-package message.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectOutputs, describeOutput, MAX_ARRAY, MAX_PORT_BYTES } from '@/cli/runOutputs';
import { didYouMean, editDistance, nearest } from '@/cli/nearest';
import { explainMissingPackage, missingPackageName } from '@/cli/missingPackage';
import { createIoBridge } from '@/cli/headlessIo';
import { ProjectRoot } from '../server/src/project';
import { openGraph } from '@/cli/graphFile';

describe('describeOutput', () => {
  it('passes scalars, strings, arrays and report objects through whole', () => {
    expect(describeOutput(3.5)).toBe(3.5);
    expect(describeOutput('mean 0.4')).toBe('mean 0.4');
    expect(describeOutput(true)).toBe(true);
    expect(describeOutput([1, 'a', null])).toEqual([1, 'a', null]);
    expect(describeOutput({ mean: 0.4, rows: [{ id: 1 }] })).toEqual({ mean: 0.4, rows: [{ id: 1 }] });
    expect(describeOutput(new Map([['a', 1]]))).toEqual({ a: 1 });
    expect(describeOutput(Number.NaN)).toBe('NaN');
    expect(describeOutput(undefined)).toBeUndefined();
  });

  it('replaces pixel and geometry buffers with $bytes and $array markers', () => {
    expect(describeOutput(new Uint8ClampedArray(12))).toEqual({ $bytes: 12 });
    expect(describeOutput(new ArrayBuffer(8))).toEqual({ $bytes: 8 });
    expect(describeOutput(new Float32Array(5))).toEqual({ $array: 'Float32Array', length: 5 });
    expect(describeOutput({ pixels: new Uint8Array(4), width: 1 })).toEqual({ pixels: { $bytes: 4 }, width: 1 });
  });

  it('marks long arrays, huge values and circular references instead of failing', () => {
    const long = describeOutput(Array.from({ length: MAX_ARRAY + 5 }, (_, index) => index)) as { $truncated: boolean; length: number; head: number[] };
    expect(long).toMatchObject({ $truncated: true, length: MAX_ARRAY + 5 });
    expect(long.head).toHaveLength(20);
    expect(describeOutput({ text: 'x'.repeat(MAX_PORT_BYTES + 10) })).toMatchObject({ text: { $truncated: true } });
    expect(describeOutput(Array.from({ length: 900 }, () => 'y'.repeat(100)))).toMatchObject({ $truncated: true, bytes: expect.any(Number) });
    const loop: Record<string, unknown> = { name: 'a' };
    loop.self = loop;
    expect(describeOutput(loop)).toEqual({ name: 'a', self: '[circular]' });
  });
});

describe('collectOutputs', () => {
  const graph = {
    inspect: () => ({ nodes: [{ id: 'm1' }, { id: 'quiet' }, { id: 'i1' }] }),
    getOutputs: (id: string) => new Map<string, unknown>(
      id === 'm1' ? [['value', 0.25], ['buffer', new Uint8Array(3)]] : id === 'i1' ? [['image', { path: '.cascade-cache/x.png' }]] : [],
    ),
  } as never;

  it('returns { node: { port: value } } for nodes that produced something', () => {
    expect(collectOutputs(graph)).toEqual({
      m1: { value: 0.25, buffer: { $bytes: 3 } },
      i1: { image: { path: '.cascade-cache/x.png' } },
    });
  });

  it('keeps only the nodes asked for', () => {
    expect(Object.keys(collectOutputs(graph, ['i1']))).toEqual(['i1']);
  });
});

describe('did you mean', () => {
  it('measures edit distance and finds near names, closest first', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(nearest('--fames', ['--frames', '--json', '--verbose'])).toEqual(['--frames']);
    expect(nearest('zzzzzz', ['--frames', '--json'])).toEqual([]);
  });

  it('writes the sentence with its leading space, or nothing', () => {
    expect(didYouMean('--jsno', ['--json', '--frames'])).toBe(' Did you mean "--json"?');
    expect(didYouMean('--qqqqqqq', ['--json'])).toBe('');
  });

  it('names a near built-in when node add is given a misspelt type', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-nearest-')));
    try {
      const file = path.join(root, 'g.cascade');
      fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes: [], connections: [] }));
      const graph = await openGraph(file);
      await expect((graph as unknown as { resolveModule(name: string): Promise<string> }).resolveModule('Ciricle'))
        .rejects.toThrow(/Did you mean .*Circle/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('missing package message', () => {
  const miss = (name: string) => new Error(`Cannot find package '${name}' imported from /p/.cascade-cache/nodes/X.mjs`);

  it('extracts the package name, scoped or not, and ignores paths', () => {
    expect(missingPackageName(miss('cascade'))).toBe('cascade');
    expect(missingPackageName(miss('@field/cascade-kit/keys'))).toBe('@field/cascade-kit');
    expect(missingPackageName(miss('lodash/fp'))).toBe('lodash');
    expect(missingPackageName(new Error("Cannot find module './local.js'"))).toBeUndefined();
    expect(missingPackageName(new Error('something else'))).toBeUndefined();
  });

  it('says to run npm install in the project, and passes other errors through', () => {
    const explained = explainMissingPackage(miss('cascade'), '/p', '/p/nodes/X/index.ts') as Error;
    expect(explained.message).toContain('npm install');
    expect(explained.message).toContain('nodes/X/index.ts');
    expect(explained.message).toContain('/p');
    expect((explained as Error & { cause?: unknown }).cause).toBeInstanceOf(Error);
    const other = new Error('boom');
    expect(explainMissingPackage(other, '/p', '/p/x.ts')).toBe(other);
  });
});

describe('absolute paths in the headless io bridge', () => {
  it('reads an absolute file as it is, while a relative one stays inside the project', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-abs-out-')));
    const inside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-abs-in-')));
    try {
      const file = path.join(outside, 'pic.bin');
      fs.writeFileSync(file, Buffer.from([1, 2, 3]));
      const bridge = createIoBridge(new ProjectRoot(inside));
      expect([...await bridge.read(file)]).toEqual([1, 2, 3]);
      await expect(bridge.read(path.join(outside, 'gone.bin'))).rejects.toThrow(/cannot load .*gone\.bin/);
      await expect(bridge.read('../escape.bin')).rejects.toThrow();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
      fs.rmSync(inside, { recursive: true, force: true });
    }
  });
});
