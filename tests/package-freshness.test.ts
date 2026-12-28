/** `verify` stops first when dist/ holds an older package build than the sources (scripts/package-freshness.mjs). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { staleDistMessage } from '../scripts/package-freshness.mjs';

const SOURCE = 1_000, BUILD = 2_000, LATER = 3_000;
let root: string;

/** Writes a file, and dates it and the folders above it. */
function put(file: string, time: number) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, '');
  for (let at = full; at !== root; at = path.dirname(at)) fs.utimesSync(at, time, time);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-freshness-'));
  for (const name of ['contracts', 'runtime', 'kit']) {
    for (const file of ['src/index.ts', 'package.json', 'tsconfig.json']) put(`packages/${name}/${file}`, SOURCE);
    for (const file of ['index.js', 'deep/part.js']) put(`dist/${name}/${file}`, BUILD);
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('passes a dist/ built after the sources, also once verify has rebuilt packages/*/dist', () => {
  expect(staleDistMessage(root)).toBeNull();
  put('packages/contracts/dist/index.js', LATER);
  expect(staleDistMessage(root)).toBeNull();
});

it('names the folder and the command when one old file lies in a current build', () => {
  fs.utimesSync(path.join(root, 'dist/contracts/index.js'), SOURCE - 1, SOURCE - 1);
  expect(staleDistMessage(root)).toMatch(/^dist\/contracts missing or older .*`npm run build:cli`/);
});

it('sees an edited, a deleted and a never built source', () => {
  put('packages/runtime/src/index.ts', LATER);
  expect(staleDistMessage(root)).toMatch(/^dist\/runtime missing/);
  fs.rmSync(path.join(root, 'packages/kit/src/index.ts'));
  expect(staleDistMessage(root)).toMatch(/^dist\/runtime, dist\/kit missing/);
  fs.rmSync(path.join(root, 'dist/contracts'), { recursive: true });
  expect(staleDistMessage(root)).toMatch(/^dist\/contracts, dist\/runtime, dist\/kit missing/);
});
