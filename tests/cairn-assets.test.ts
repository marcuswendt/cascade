/**
 * `cascade.image.CairnAsset` and the host's `assets.resolve`.
 *
 * The JSON fixtures are NOT captured from real Cairn output (no piece existed
 * to inspect when this was written): they pin the tolerant parser's accepted
 * shapes. See src/cli/cairnAssets.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAddress, parseAsset, resolveCairnAddress } from '@/cli/cairnAssets';
import { createNodeAssetCapability } from '@/cli/nodeAssets';
import { ProjectRoot } from '../server/src/project';
import { executeCairnAsset } from '../packages/runtime/src/builtins/image/kernelNodes.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const showing = (json: unknown) => async () => JSON.stringify(json);

describe('parseAddress', () => {
  it('reads pinned, latest and bare addresses', () => {
    expect(parseAddress('cairn:asset/ast_abc@v5')).toEqual({ id: 'ast_abc', version: 5 });
    expect(parseAddress('cairn:asset/ast_abc@latest')).toEqual({ id: 'ast_abc', version: 'latest' });
    expect(parseAddress('cairn:asset/ast_abc')).toEqual({ id: 'ast_abc', version: 'latest' });
  });
  it('refuses anything else', () => {
    expect(() => parseAddress('substrate:ref/x')).toThrow(/not a Cairn asset address/);
    expect(() => parseAddress('cairn:asset/a/b')).toThrow();
  });
});

describe('parseAsset', () => {
  it('accepts versions[] with v + file', () => {
    const asset = parseAsset({ id: 'a', kind: 'image', versions: [{ v: 1, file: '/x/1.png' }, { v: 2, file: '/x/2.png' }] }, 'a');
    expect(asset.versions.map((v) => v.number)).toEqual([1, 2]);
  });
  it('accepts a wrapped asset, "vN" strings, path/url/files[0]', () => {
    const asset = parseAsset({ asset: { kind: 'image', versions: [{ version: 'v3', path: '/p.png' }, { n: 4, url: 'file:///u.png' }, { number: 5, files: [{ file: '/f.png' }] }] } }, 'a');
    expect(asset.versions).toEqual([{ number: 3, file: '/p.png' }, { number: 4, file: 'file:///u.png' }, { number: 5, file: '/f.png' }]);
  });
  it('accepts versions keyed by name', () => {
    expect(parseAsset({ kind: 'image', versions: { v1: { file: '/a.png' }, v2: { file: '/b.png' } } }, 'a').versions).toHaveLength(2);
  });
  it('says what is missing', () => {
    expect(() => parseAsset({ kind: 'image', versions: [] }, 'a')).toThrow(/no version with a file/);
  });
});

describe('resolveCairnAddress', () => {
  const asset = { id: 'a', kind: 'image', versions: [{ v: 1, file: '/x/1.png' }, { v: 3, file: '/x/3.png' }, { v: 2, file: '/x/2.png' }] };
  it('picks the pinned version, and the highest for latest or bare', async () => {
    expect((await resolveCairnAddress('cairn:asset/a@v2', showing(asset))).source).toBe('/x/2.png');
    expect((await resolveCairnAddress('cairn:asset/a@latest', showing(asset))).version).toBe(3);
    expect((await resolveCairnAddress('cairn:asset/a', showing(asset))).source).toBe('/x/3.png');
  });
  it('asks cairn for that asset as JSON', async () => {
    let args: string[] = [];
    await resolveCairnAddress('cairn:asset/a', async (a) => { args = a; return JSON.stringify(asset); });
    expect(args).toEqual(['assets', 'show', 'a', '--json']);
  });
  it('names a missing version', async () => {
    await expect(resolveCairnAddress('cairn:asset/a@v9', showing(asset))).rejects.toThrow(/no v9 \(versions: v1, v3, v2\)/);
  });
  it('names a non-image kind', async () => {
    await expect(resolveCairnAddress('cairn:asset/a', showing({ ...asset, kind: 'video' }))).rejects.toThrow(/is a video asset/);
  });
  it('checks the extension when no kind is given', async () => {
    await expect(resolveCairnAddress('cairn:asset/a', showing({ versions: [{ v: 1, file: '/x/a.mp4' }] }))).rejects.toThrow(/\.mp4/);
  });
  it('refuses remote and relative files', async () => {
    await expect(resolveCairnAddress('cairn:asset/a', showing({ kind: 'image', versions: [{ v: 1, file: 'https://x/y.png' }] }))).rejects.toThrow(/remote/);
    await expect(resolveCairnAddress('cairn:asset/a', showing({ kind: 'image', versions: [{ v: 1, file: 'y.png' }] }))).rejects.toThrow(/relative/);
  });
  it('reports non-JSON output', async () => {
    await expect(resolveCairnAddress('cairn:asset/a', async () => 'oops')).rejects.toThrow(/not JSON/);
  });
});

describe('headless assets.resolve', () => {
  it('copies the version file into .cascade-cache/cairn and returns a readable project path', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-cairn-'));
    roots.push(root);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-vault-'));
    roots.push(outside);
    const file = path.join(outside, 'piece.png');
    fs.writeFileSync(file, Buffer.from('not really a png'));
    const assets = createNodeAssetCapability(new ProjectRoot(root), {
      runCairn: async () => JSON.stringify({ id: 'a', kind: 'image', versions: [{ v: 2, file }] }),
    });
    const resolved = await assets.resolve!('cairn:asset/a@v2');
    expect(resolved.source).toBe(file);
    expect(resolved.version).toBe(2);
    expect(resolved.path.startsWith('.cascade-cache/cairn/')).toBe(true);
    expect(Buffer.from(await assets.read(resolved, { signal: new AbortController().signal })).toString()).toBe('not really a png');
  });
});

describe('cascade.image.CairnAsset', () => {
  const pixels = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) };
  function run(assets: Record<string, unknown>, props: Record<string, unknown> = {}) {
    let out: unknown;
    const done = executeCairnAsset({
      nodeId: 'n1',
      props: { address: 'cairn:asset/a@v1', resolutionMode: 'original', maxResolution: [2048, 2048], fixedResolution: [512, 512], ...props },
      inputs: {},
      capabilities: { assets },
      signal: new AbortController().signal,
      outputs: { image: { set: (v: unknown) => (out = v) } },
    } as never);
    return { done, out: () => out };
  }
  const base = {
    imagePixels: () => pixels,
    keepImage: async () => ({ path: '.cascade-cache/n1.png' }),
  };

  it('outputs the resolved image like Image does', async () => {
    let asked = '';
    const r = run({ ...base, resolve: async (a: string) => { asked = a; return { path: '.cascade-cache/cairn/a.png', source: '/v/a.png', kind: 'image', version: 1 }; } });
    await r.done;
    expect(asked).toBe('cairn:asset/a@v1');
    expect(r.out()).toMatchObject({ path: '.cascade-cache/n1.png', size: [2, 1] });
  });
  it('resizes with the same modes as Image', async () => {
    const r = run({ ...base, resolve: async () => ({ path: 'x.png', source: '/x', kind: 'image', version: 1 }) }, { resolutionMode: 'fixed', fixedResolution: [4, 2] });
    await r.done;
    expect(r.out()).toMatchObject({ size: [4, 2] });
  });
  it('does nothing without an address', async () => {
    const r = run({ ...base }, { address: ' ' });
    await r.done;
    expect(r.out()).toBeUndefined();
  });
  it('errors clearly on a host that cannot resolve (Studio)', async () => {
    await expect(run({ ...base }).done).rejects.toThrow(/cannot resolve Cairn assets/);
  });
});
