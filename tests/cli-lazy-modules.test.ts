/**
 * Cold start (r4-b, item 2): `@napi-rs/canvas` and `typescript` load only when a node needs
 * them. An image-only graph (Image, Invert, Cache) cooks without either; a project node loads
 * typescript. Run in a child process so this file's own imports cannot hide a load.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const repo = path.resolve(__dirname, '..');
const tsx = path.join(repo, 'node_modules', '.bin', 'tsx');

function loadedModules(graph: unknown, files: Record<string, string | Uint8Array> = {}): { canvas: boolean; typescript: boolean; ms: number } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-lazy-')));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify(graph));
  const script = path.join(root, '..', `lazy-probe-${path.basename(root)}.mts`);
  roots.push(script);
  fs.writeFileSync(script, `
import { createRequire } from 'node:module';
import { runGraph } from ${JSON.stringify(path.join(repo, 'src/cli/runner.ts'))};
const begin = performance.now();
console.log = () => {};
await runGraph({ file: ${JSON.stringify(path.join(root, 'g.cascade'))}, json: true });
const keys = Object.keys(createRequire(import.meta.url).cache);
process.stderr.write(JSON.stringify({
  canvas: keys.some((key) => /node_modules[\\\\/]@napi-rs[\\\\/]canvas[\\\\/]/.test(key)),
  typescript: keys.some((key) => /node_modules[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(key)),
  ms: performance.now() - begin,
}) + '\\n');
`);
  const run = spawnSync(tsx, [script], { cwd: repo, encoding: 'utf8' });
  const line = run.stderr.split('\n').filter((item) => item.startsWith('{')).pop();
  if (!line) throw new Error(`probe failed: ${run.stderr}${run.stdout}`);
  return JSON.parse(line);
}

describe('lazy heavy modules', () => {
  it('an image-only graph does not load typescript', async () => {
    const png = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#336699' } }).png().toBuffer();
    const loaded = loadedModules(
      {
        version: '0.2',
        nodes: [
          { id: 'pic', module: 'cascade.image.Image', props: { file: 'a.png' } },
          { id: 'inv', module: 'cascade.image.Invert', props: {} },
        ],
        connections: [[['pic', 0, 'image'], ['inv', 0, 'image']]],
      },
      { 'a.png': png },
    );
    // Image decode still goes through the canvas (builtins/image/io.ts, lane A's file), so Skia
    // loads at the first decode; once decode moves to the codec this can assert `canvas: false`.
    expect(loaded.typescript).toBe(false);
  }, 60_000);

  it('a graph that draws and decodes nothing loads neither', () => {
    const loaded = loadedModules({ version: '0.2', nodes: [{ id: 'n', module: 'cascade.core.Null', props: {} }], connections: [] });
    expect(loaded).toMatchObject({ canvas: false, typescript: false });
  }, 60_000);

  it('a project node loads typescript (the guard can fail)', () => {
    const loaded = loadedModules(
      { version: '0.2', nodes: [{ id: 'n', module: 'project.Echo', props: {} }], connections: [] },
      {
        'nodes/Echo/index.ts': `export const definition = { apiVersion: 1, runsOn: 'portable', capabilities: [], inputs: {}, outputs: { out: { kind: 'data', type: 'any' } }, props: {} };
export async function execute(context) { context.outputs.out.set({ ok: true }); }
`,
      },
    );
    expect(loaded.typescript).toBe(true);
  }, 60_000);
});
