/**
 * scripts/precompress.mjs keeps each .br/.gz in a cache keyed by the file's
 * bytes (Round 11: 30 of a 43 s build was compressing vendor files that never
 * change). A second run over the same files must do no compression work and
 * write the same bytes a fresh compress does; a damaged entry is redone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.resolve(import.meta.dirname, '..', 'scripts', 'precompress.mjs');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-precompress-'));
  roots.push(root);
  const dist = path.join(root, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'export const value = 1;\n'.repeat(400));
  fs.writeFileSync(path.join(dist, 'assets', 'style.css'), 'body { margin: 0 }\n'.repeat(200));
  fs.writeFileSync(path.join(dist, 'small.json'), '{}'); // under 1 KB: skipped
  return { root, dist, cache: path.join(root, 'cache') };
}

const run = (dist: string, cache: string) =>
  execFileSync(process.execPath, [script, dist], { encoding: 'utf8', env: { ...process.env, CASCADE_PRECOMPRESS_CACHE: cache } });

const outputs = (dist: string) => Object.fromEntries(
  ['assets/app.js.br', 'assets/app.js.gz', 'assets/style.css.br', 'assets/style.css.gz'].map((name) => [name, fs.readFileSync(path.join(dist, name)).toString('base64')]),
);

describe('precompress cache', () => {
  it('reuses every result on a second run, byte for byte what a fresh compress writes', () => {
    const { dist, cache } = fixture();
    expect(run(dist, cache)).toContain('0 cached, 2 compressed');
    const first = outputs(dist);
    for (const name of Object.keys(first)) fs.rmSync(path.join(dist, name));
    expect(run(dist, cache)).toContain('2 cached, 0 compressed');
    expect(outputs(dist)).toEqual(first);
    expect(run(dist, 'off')).toContain('cache off');
    expect(outputs(dist)).toEqual(first);
    expect(fs.existsSync(path.join(dist, 'small.json.br'))).toBe(false);
  });

  it('compresses a changed file again, and redoes a damaged cache entry', () => {
    const { dist, cache } = fixture();
    run(dist, cache);
    fs.appendFileSync(path.join(dist, 'assets', 'app.js'), '// edited\n');
    expect(run(dist, cache)).toContain('1 cached, 1 compressed');

    const fresh = outputs(dist);
    for (const shard of fs.readdirSync(cache)) {
      for (const name of fs.readdirSync(path.join(cache, shard))) fs.writeFileSync(path.join(cache, shard, name), 'damaged');
    }
    expect(run(dist, cache)).toContain('0 cached, 2 compressed');
    expect(outputs(dist)).toEqual(fresh);
  });
});
