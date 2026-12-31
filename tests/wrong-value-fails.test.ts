/**
 * A value of the wrong shape fails and is named, in `set`, `check`, `run` and
 * `sweep`: a colour typed on an `array` used to pass and draw near-black.
 * Only the top level is looked at. A type Cascade does not know never fails.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { checkProjectGraph, runDeterministicProjectGraph } from '@/cli/projectRuntime';
import { parseSweepArgs, runSweep } from '@/cli/sweep';
import { coerceValue } from '../packages/runtime/src/edit/parameters';
import { inputValue, outputValue, runtimeValue } from '../packages/runtime/src/runtimeValues';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const DOTS = `
export const definition = {
  apiVersion: 1, runsOn: 'portable', capabilities: [],
  inputs: { points: { kind: 'data', type: 'array', default: [] } },
  outputs: { image: { kind: 'data', type: 'any' }, list: { kind: 'data', type: 'array' } },
  props: { stops: { type: 'array', default: [] }, file: { type: 'string', default: 'a.png' }, bad: { type: 'bool', default: false } }
};
export async function execute({ props, outputs }) {
  outputs.image.set({ path: props.file });
  outputs.list.set(props.bad ? 'not a list' : new Float32Array(3));
}
`;
const OWN_TYPE = `
export const definition = {
  apiVersion: 1, runsOn: 'portable', capabilities: [],
  inputs: { a: { kind: 'data', type: 'project.Palette', default: null }, b: { kind: 'data', type: 'project.Palette', default: null } },
  outputs: { out: { kind: 'data', type: 'project.Palette' } },
  props: {}
};
export async function execute({ outputs }) { outputs.out.set('anything'); }
`;

async function project(nodes: unknown[], connections: unknown[] = []): Promise<{ root: string; file: string; document: any }> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-wrong-value-')));
  roots.push(root);
  for (const [name, code] of Object.entries({ Dots: DOTS, Own: OWN_TYPE })) {
    fs.mkdirSync(path.join(root, 'nodes', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', name, 'index.ts'), code);
  }
  for (const [name, background] of [['a.png', '#ff0000'], ['same.png', '#ff0000'], ['b.png', '#0000ff']] as const)
    await sharp({ create: { width: 40, height: 20, channels: 3, background } }).png().toFile(path.join(root, name));
  const document = { version: '0.2', nodes, connections };
  const file = path.join(root, 'g.cascade');
  fs.writeFileSync(file, JSON.stringify(document));
  return { root, file, document };
}

describe('the shape of a value', () => {
  const bad: [string, unknown][] = [
    ['array', '#5fc7b8'], ['array', { a: 1 }], ['array', 3], ['array', new DataView(new ArrayBuffer(4))],
    ['object', 'text'], ['object', 4],
    ['geometry', 'text'], ['geometry', { points: [] }],
    ['camera', { focal: 50 }], ['light', { type: 'lamp' }], ['scene', { geometry: [] }],
  ];
  it.each(bad)('refuses %s given %o, naming the port, the type and what came', (type, value) => {
    const message = new RegExp(`^coral\\.points .*expected ${type}, got `);
    expect(() => runtimeValue(value, type, false, 'coral.points')).toThrow(message);
    expect(() => inputValue(value, { type }, 'coral.points')).toThrow(message);
    expect(() => outputValue(value, { type }, 'coral.points', 'trust')).toThrow(message);
  });

  it('takes lists and typed arrays, and does not look inside', () => {
    const inside = new Proxy([1, 2], { get(target, key) { if (key === '0') throw new Error('walked'); return Reflect.get(target, key); } });
    for (const value of [[], [1, 'a', null], new Float32Array(2), new Uint8ClampedArray(2), inside])
      expect(outputValue(value, { type: 'array' }, 'n.out', 'trust')).toBe(value);
  });

  it('keeps null passing, and never fails a type it does not know', () => {
    for (const type of ['array', 'object', 'geometry', 'camera', 'light', 'scene']) expect(runtimeValue(null, type, false, 'n.a')).toBeNull();
    expect(runtimeValue('x', 'project.Palette', false, 'n.a')).toBe('x');
    expect(runtimeValue('x', 'image', false, 'n.a')).toBe('x');
  });
});

describe('a colour typed on an array', () => {
  const expected = /coral\.(points|stops) .*array.*#5fc7b8/;

  it('fails in set', () => {
    const slot = { field: 'props', type: 'array', hasDefault: true, default: [] } as never;
    expect(() => coerceValue('#5fc7b8', slot, true, 'coral.stops')).toThrow(expected);
    expect(coerceValue('["#5fc7b8"]', slot, true, 'coral.stops')).toEqual(['#5fc7b8']);
  });

  it.each([['props', 'stops'], ['inputs', 'points']])('fails in check and run, in %s', async (section, name) => {
    const { file, document } = await project([{ id: 'coral', module: 'project.Dots', [section]: { [name]: '#5fc7b8' } }]);
    await expect(checkProjectGraph(file, document)).rejects.toThrow(expected);
    await expect(runDeterministicProjectGraph(file, document)).rejects.toThrow(expected);
  }, 60_000);

  it('fails when a node returns it', async () => {
    const { file, document } = await project([{ id: 'coral', module: 'project.Dots', props: { bad: true } }]);
    await expect(runDeterministicProjectGraph(file, document)).rejects.toThrow(/coral\.list .*expected array, got string "not a list"/);
  }, 60_000);

  it('fails every cell of a sweep', async () => {
    const { root, file } = await project([{ id: 'coral', module: 'project.Dots' }]);
    const result = await runSweep(parseSweepArgs([file, 'coral.stops=#5fc7b8,#e8a13a', '--out', path.join(root, 'out')]));
    expect(result.status).toBe('failed');
    expect(result.cells[0]!.error).toMatch(expected);
  }, 60_000);
});

describe('a type Cascade does not know', () => {
  it('runs, and is warned about once', async () => {
    const { file, document } = await project(
      [{ id: 'one', module: 'project.Own' }, { id: 'two', module: 'project.Own' }],
      [[['one', 0, 'out'], ['two', 0, 'a']]],
    );
    for (const call of [checkProjectGraph, runDeterministicProjectGraph]) {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await call(file, document);
      const said = warn.mock.calls.flat().join('\n');
      expect(said.match(/runtime\/unchecked-type/g)).toHaveLength(1);
      expect(said).toContain('project.Palette');
      warn.mockRestore();
    }
  }, 60_000);
});

describe('sweep names variants with identical pictures', () => {
  const sweep = async (values: string) => {
    const { root, file } = await project([{ id: 'coral', module: 'project.Dots' }]);
    return runSweep(parseSweepArgs([file, `coral.file=${values}`, '--out', path.join(root, 'out'), '--cell', '40']));
  };

  it('in the result and the manifest, and still completes', async () => {
    const result = await sweep('a.png,b.png,same.png');
    expect(result.status).toBe('completed');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0]).toMatch(/identical/);
    expect(result.warnings![0]).toContain('#1  file a.png');
    expect(result.warnings![0]).toContain('#3  file same.png');
    expect(result.warnings![0]).not.toContain('b.png');
    expect(JSON.parse(fs.readFileSync(result.manifest, 'utf8')).warnings).toEqual(result.warnings);
  }, 60_000);

  it('and says nothing when they differ or there is one', async () => {
    expect((await sweep('a.png,b.png')).warnings).toBeUndefined();
    expect((await sweep('a.png')).warnings).toBeUndefined();
  }, 60_000);
});
