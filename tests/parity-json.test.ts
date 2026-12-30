/**
 * `cascade parity --json` fails when the report does: a script that reads only
 * the exit status must not take a graph with a missing output for a match.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureEnvelope } from '@/cli/jsonEnvelope';
import { compareSnapshots, runParityCommand, type ParityReport, type Snapshot } from '@/cli/parity';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/**
 * A one-node project; `body` runs in every cook, with `cook` counting them from 1.
 * The runtime refuses `globalThis` in a node (architecture/ambient-state), so the
 * node reads its cook number from `Math.cbrt(0)`, which the test replaces with a
 * counter. All three cooks run in this process, so the replacement reaches them.
 */
function project(body: string): string {
  let cooks = 0;
  vi.spyOn(Math, 'cbrt').mockImplementation(() => ++cooks);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-parity-json-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'nodes', 'Sometimes'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Sometimes', 'index.ts'), `
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  outputs: { always: { kind: 'data', type: 'int' }, sometimes: { kind: 'data', type: 'int' } },
} as const;
export function execute(context) {
  const cook = Math.cbrt(0);
  console.log('a node that logs');
  context.outputs.always.set(1);
  ${body}
}
`);
  const file = path.join(root, 'index.cascade');
  fs.writeFileSync(file, JSON.stringify({
    version: '0.2',
    nodes: [{ id: 'node', module: 'project.Sometimes', source: 'project', position: [0, 0] }],
    connections: [],
  }));
  return file;
}

async function parityJson(file: string, ...flags: string[]) {
  let stdout = '';
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { stdout += String(chunk); return true; });
  const status = await runParityCommand([file, '--json', ...flags]);
  write.mockRestore();
  return { status, report: JSON.parse(stdout) as ParityReport };
}

const verdicts = (report: ParityReport) =>
  Object.fromEntries(report.ports.map((port) => [port.port, [port.repeat.verdict, port.studio?.verdict]]));

describe('cascade parity --json', () => {
  it('returns 0 for a graph that agrees', async () => {
    const { status, report } = await parityJson(project('context.outputs.sometimes.set(2);'));
    expect(report).toMatchObject({ ok: true, failures: {} });
    expect(verdicts(report)).toEqual({ always: ['same', 'same'], sometimes: ['same', 'same'] });
    expect(status).toBe(0);
  });

  it('returns 1, with the report, when the second headless cook lacks an output', async () => {
    const { status, report } = await parityJson(project('if (cook !== 2) context.outputs.sometimes.set(2);'));
    expect(verdicts(report)).toEqual({ always: ['same', 'same'], sometimes: ['missing', 'same'] });
    expect(report.ok).toBe(false);
    expect(status).toBe(1);
  });

  it('returns 1 when Studio lacks an output', async () => {
    const { status, report } = await parityJson(project('if (cook < 3) context.outputs.sometimes.set(2);'));
    expect(verdicts(report).sometimes).toEqual(['same', 'missing']);
    expect(status).toBe(1);
  });

  it('returns 1 when only Studio has an output', async () => {
    const { status, report } = await parityJson(project('if (cook === 3) context.outputs.sometimes.set(2);'));
    expect(verdicts(report).sometimes).toEqual(['same', 'missing']);
    expect(status).toBe(1);
  });

  it('keeps the report in the envelope beside the error', async () => {
    const file = project('if (cook !== 2) context.outputs.sometimes.set(2);');
    const envelope = await captureEnvelope(async () => {
      process.exitCode = await runParityCommand([file, '--json', '--no-studio']);
    });
    expect(envelope).toMatchObject({ ok: false, error: { message: '1 of 2 outputs differ' }, data: { ok: false } });
    expect(envelope.warnings).toContain('a node that logs');
  });

  it('counts an output absent on either side as missing', () => {
    const value: Snapshot = { kind: 'value', digest: 'a', json: '1' };
    expect(compareSnapshots(value, undefined, 255).verdict).toBe('missing');
    expect(compareSnapshots(undefined, value, 255).verdict).toBe('missing');
    expect(compareSnapshots(value, { kind: 'missing' }, 255).verdict).toBe('missing');
  });
});
