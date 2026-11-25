import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { keyReport, parseEnvFile, requireKey, resolveKey } from '../dist/keys.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'kit-keys-'));
  const project = join(dir, 'project');
  const shared = join(dir, 'shared.env');
  return { dir, project, shared };
}

test('order: process env, then project .env, then the shared store', async () => {
  const { dir, project, shared } = fixture();
  const { mkdirSync } = await import('node:fs');
  mkdirSync(project);
  writeFileSync(shared, 'A=shared-a\nB=shared-b\nC=shared-c\n');
  writeFileSync(join(project, '.env'), '# note\nexport B="project-b"\nC=\n');
  const options = { project, shared, env: { A: 'env-a' } };
  assert.deepEqual(resolveKey('A', options), { name: 'A', value: 'env-a', source: 'env' });
  assert.deepEqual(resolveKey('B', options), { name: 'B', value: 'project-b', source: 'project' });
  assert.deepEqual(resolveKey('C', options), { name: 'C', value: 'shared-c', source: 'shared' });
  assert.equal(resolveKey('D', options), undefined);
  assert.equal(resolveKey(['D', 'B'], options)?.name, 'B');
  assert.ok(dir);
});

test('requireKey names the places and never a value; keyReport carries no values', () => {
  const { shared, project } = fixture();
  writeFileSync(shared, 'SECRET_KEY=hunter2\n');
  assert.throws(() => requireKey('MISSING', { project, shared, env: {} }), /no MISSING: set it in the environment/);
  const report = keyReport(['SECRET_KEY', 'MISSING'], { project, shared, env: {} });
  assert.deepEqual(report, [{ name: 'SECRET_KEY', source: 'shared' }, { name: 'MISSING', source: undefined }]);
  assert.ok(!JSON.stringify(report).includes('hunter2'));
});

test('parseEnvFile tolerates a missing file', () => {
  assert.deepEqual(parseEnvFile('/nonexistent/.env'), {});
});
