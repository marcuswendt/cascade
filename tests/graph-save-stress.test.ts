/** Real processes saving one graph at once, some of them killed: every save that was reported is in the file. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { revisionOf, saveGraphFile } from '../server/src/graphSave.js';

const repo = path.resolve(import.meta.dirname, '..');
let root: string;
let file: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-stress-'));
  file = path.join(root, 'art.cascade');
  fs.writeFileSync(file, '{"entries":[]}');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const save = (target: string, text: string) => saveGraphFile(target, text, { base: revisionOf(fs.readFileSync(target, 'utf8')) });

/** Resolves to what the worker printed; killed once it has printed `killAfter` entries. */
function worker(name: string, count: number, killAfter = Infinity): Promise<{ printed: string[]; code: number | null; signal: string | null; errors: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(repo, 'tests/fixtures/graph-save-worker.ts'), file, name, String(count)], { cwd: repo });
  let output = '', errors = '';
  child.stdout.on('data', (data) => {
    output += data;
    if (output.split('\n').length > killAfter) child.kill('SIGKILL');
  });
  child.stderr.on('data', (data) => { errors += data; });
  return new Promise((resolve) => child.once('close', (code, signal) => resolve({ printed: output.split('\n').filter(Boolean), code, signal, errors })));
}

it('no reported save is lost between processes, killed ones included', async () => {
  const results = await Promise.all([
    worker('a', 25), worker('b', 25), worker('c', 25),
    worker('d', 100_000, 3), worker('e', 100_000, 7), worker('f', 100_000, 12),
  ]);
  expect(results.map(({ code, signal }) => code ?? signal), results.map(({ errors }) => errors).join('')).toEqual([0, 0, 0, 'SIGKILL', 'SIGKILL', 'SIGKILL']);
  const { entries } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const printed = results.flatMap((result) => result.printed);
  expect(printed.length).toBeGreaterThanOrEqual(75 + 3 + 7 + 12);
  expect(printed.filter((entry) => !entries.includes(entry))).toEqual([]);
  expect(new Set(entries).size).toBe(entries.length);
  await save(file, '{"entries":["last"]}');
  expect(fs.readdirSync(root)).toEqual(['art.cascade']);
}, 90_000);

it.each([0o664, 0o600])('keeps the file mode %o', async (mode) => {
  fs.chmodSync(file, mode);
  await save(file, '{"entries":[1]}');
  expect(fs.statSync(file).mode & 0o7777).toBe(mode);
});

it('writes through a symlink and keeps it', async () => {
  const link = path.join(root, 'link.cascade');
  fs.symlinkSync('art.cascade', link);
  await save(link, '{"entries":[2]}');
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
  expect(fs.readFileSync(file, 'utf8')).toBe('{"entries":[2]}');
});
