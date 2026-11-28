/**
 * Preflight: what a graph needs that no node tells it until it cooks. Fake
 * definitions keep each case about one rule: a file prop, a range, WebGL2, a
 * key, the Python environment.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertPreflight, preflightIssues } from '@/cli/preflight';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(files: Record<string, string> = {}): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-preflight-')));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const registration = (extra: Record<string, unknown> = {}) => ([{
  moduleId: 'test.Thing',
  definition: {
    props: {
      source: { type: 'string', default: '', file: true },
      amount: { type: 'number', default: 0, min: 0, max: 1 },
      ...(extra.props as object | undefined),
    },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'props')),
  },
}] as never);

const doc = (props: Record<string, unknown>, module = 'test.Thing') => ({ nodes: [{ id: 'n1', module, props }] });
const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe('preflight: files', () => {
  it('reports a file prop whose file is missing, as an error naming the node and the path', () => {
    const issues = preflightIssues(project(), doc({ source: 'assets/none.png' }), registration());
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'file-missing', severity: 'error', node: 'n1' });
    expect(issues[0]!.message).toContain('assets/none.png');
  });

  it('accepts a file that exists, a URL, an expression-bound prop and the run cache', () => {
    const root = project({ 'a.png': 'x' });
    expect(preflightIssues(root, doc({ source: 'a.png' }), registration())).toEqual([]);
    expect(preflightIssues(root, doc({ source: 'https://example.com/a.png' }), registration())).toEqual([]);
    expect(preflightIssues(root, doc({ source: { value: 'gone.png', expression: 'x' } }), registration())).toEqual([]);
    expect(preflightIssues(root, doc({ source: '.cascade-cache/made-later.png' }), registration())).toEqual([]);
  });

  it('refuses a path that leaves the project', () => {
    const issues = preflightIssues(project(), doc({ source: '../../outside.png' }), registration());
    expect(codes(issues)).toEqual(['file-outside']);
    expect(issues[0]!.severity).toBe('error');
  });

  it('warns about an absolute path that exists and errors on one that does not', () => {
    const root = project();
    const real = path.join(project({ 'b.png': 'x' }), 'b.png');
    const warned = preflightIssues(root, doc({ source: real }), registration());
    expect(warned).toMatchObject([{ code: 'file-absolute', severity: 'warning' }]);
    const missing = preflightIssues(root, doc({ source: path.join(root, 'nope', 'c.png') }), registration());
    expect(missing).toMatchObject([{ code: 'file-missing', severity: 'error' }]);
  });
});

describe('preflight: range, webgl2, keys, python', () => {
  it('flags a value outside min and max as a warning, scalar or vector', () => {
    const root = project();
    expect(preflightIssues(root, doc({ amount: 24 }), registration())).toMatchObject([{ code: 'out-of-range', severity: 'warning' }]);
    expect(preflightIssues(root, doc({ amount: 0.5 }), registration())).toEqual([]);
    expect(codes(preflightIssues(root, doc({ amount: [0.2, 3] }), registration()))).toEqual(['out-of-range']);
  });

  it('refuses a webgl2 node on a headless host and accepts it where the host has one', () => {
    const root = project();
    const definitions = registration({ requires: ['webgl2'] });
    expect(preflightIssues(root, doc({}), definitions)).toMatchObject([{ code: 'webgl2', severity: 'error' }]);
    expect(preflightIssues(root, doc({}), definitions, { webgl2: true })).toEqual([]);
  });

  it('names a missing key, never a value, and clears when the environment has it', () => {
    const root = project();
    const definitions = registration({ keys: ['CASCADE_TEST_KEY_A|CASCADE_TEST_KEY_B'] });
    const env = { CASCADE_SHARED_ENV: path.join(root, 'no-store.env') };
    const missing = preflightIssues(root, doc({}), definitions, { webgl2: false, env });
    expect(missing).toMatchObject([{ code: 'missing-key', severity: 'error' }]);
    expect(missing[0]!.message).toContain('CASCADE_TEST_KEY_A or CASCADE_TEST_KEY_B');
    expect(preflightIssues(root, doc({}), definitions, { webgl2: false, env: { ...env, CASCADE_TEST_KEY_B: 'secret-value' } })).toEqual([]);
    const withProjectEnv = project({ '.env': 'CASCADE_TEST_KEY_A=secret-value\n' });
    expect(preflightIssues(withProjectEnv, doc({}), definitions, { webgl2: false, env })).toEqual([]);
  });

  it('reports a declared Python environment that is not built, only when a project node is in the graph', () => {
    const root = project({ 'cascade.json': JSON.stringify({ python: { requirements: ['numpy'] } }) });
    const withProjectNode = { nodes: [{ id: 'p1', module: 'project.Thing', props: {} }] };
    expect(preflightIssues(root, withProjectNode, [])).toMatchObject([{ code: 'python-env', severity: 'error' }]);
    expect(preflightIssues(root, { nodes: [] }, [])).toEqual([]);
  });
});

describe('assertPreflight', () => {
  it('throws one error naming every problem, and nothing when only warnings remain', () => {
    const root = project();
    const file = path.join(root, 'g.cascade');
    const bad = doc({ source: 'a.png', amount: 5 });
    expect(() => assertPreflight(file, bad, registration())).toThrow(/cannot run[\s\S]*\[file-missing\]/);
    expect(() => assertPreflight(file, doc({ amount: 5 }), registration())).not.toThrow();
  });
});
