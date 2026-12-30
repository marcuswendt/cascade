/** `cascade piece`: one file of settings and a draw function becomes an ordinary graph, a sheet and a version. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseCsv, readSettings, settingFields } from '../server/src/runtime/piece.js';
import { runPieceCommand } from '../src/cli/piece.js';
import { runGraphCommand } from '../src/cli/graphCommands.js';

afterEach(() => { vi.restoreAllMocks(); });
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const workerEntry = { script: path.resolve('src/cli/index.ts'), execArgv: ['--import', 'tsx'] };

const settings = {
  canvas: { size: [120, 150], background: '#F3F0EA' },
  form: { size: 0.3, count: 4, lineWidth: 2, on: true, palette: ['#112233', '#ffaa00'], centre: [0.5, 0.5], stops: [1, 2, 3, 4, 5] },
};

describe('settings to props', () => {
  it('infers types and groups, and gives back what was written', () => {
    const fields = settingFields(settings);
    expect(Object.fromEntries(fields.map(({ prop, type }) => [prop, type]))).toEqual({
      canvasSize: 'vec2i', canvasBackground: 'color', formSize: 'float', formCount: 'int', formLineWidth: 'float', formOn: 'bool',
      formPalette1: 'color', formPalette2: 'color', formCentre: 'vec2', formStops: 'string',
    });
    expect(fields.find(({ prop }) => prop === 'formLineWidth')!.label).toBe('Form: line width');
    expect(readSettings(settings, Object.fromEntries(fields.map((field) => [field.prop, field.default])))).toEqual(settings);
    expect((readSettings(settings, { formPalette2: [1, 0, 0, 1] }) as any).form.palette).toEqual(['#112233', '#ff0000']);
    expect(() => (readSettings(settings, {}) as any).form.szie).toThrow(/settings.form has no "szie" \(it has size, count/);
    expect(() => settingFields({ aB: { c: 1 }, a: { bC: 1 } })).toThrow(/also settings/);
  });

  it('reads quoted CSV cells and number columns', () => {
    expect(parseCsv('name,n\r\n"a, ""b""",1.5\nc,\n')).toEqual([{ name: 'a, "b"', n: 1.5 }, { name: 'c', n: null }]);
  });
});

async function project(source: string) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-piece-')));
  await fs.writeFile(path.join(dir, 'cascade.json'), '{ "name": "t", "writes": ["out"] }');
  await fs.writeFile(path.join(dir, 'piece.ts'), source);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  return { dir, file: path.join(dir, 'piece.ts'), graph: path.join(dir, 'piece.cascade'), printed: () => log.mock.calls.splice(0).flat().join('\n') };
}
const DRAW = `export async function draw({ g, w, h, s, t }) {
  g.fillStyle = s.form.ink;
  g.fillRect(t * w / 2, 0, w * s.form.size, h);
}`;

describe('cascade piece', () => {
  it('makes an ordinary graph, writes only the version, keeps graph values, names the broken line', async () => {
    const { dir, file, graph, printed } = await project(`export const settings = { canvas: { size: [120, 150] }, form: { size: 0.3, ink: '#112233' } };\n${DRAW}`);
    await runPieceCommand([file, 'v1']);
    expect(printed().split('\n').length).toBeLessThanOrEqual(3);
    expect(await fs.readdir(path.join(dir, 'out'))).toEqual(['v1.png']);
    expect(JSON.parse(await fs.readFile(graph, 'utf8')).nodes).toMatchObject([{ id: 'piece', module: 'project.Piece' }]);

    const before = await fs.readFile(path.join(dir, 'out', 'v1.png'));
    await runGraphCommand(['set', graph, 'piece.formSize', '0.8'], { json: false });
    printed();
    await runPieceCommand([file, 'v2']);
    expect(printed()).toContain('overrides the file: formSize 0.8');
    expect((await fs.readFile(path.join(dir, 'out', 'v2.png'))).equals(before)).toBe(false);
    await expect(runPieceCommand([file, 'v1'])).rejects.toThrow(/stays as delivered; write v3/);

    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('g.fillRect(', 'g.fillRekt('));
    await expect(runPieceCommand([file])).rejects.toThrow(/^piece\.ts:4: g\.fillRekt is not a function \| g\.fillRekt/);
    // What `shade` throws: the shader's own line, found in the file (no GPU needed to check it).
    await fs.writeFile(file, 'const wgsl = `\n  return mxi(a);\n`;\nexport const settings = { form: { size: 1 } };\nexport function draw() {\n  throw Object.assign(new Error("WGSL: no mxi | return mxi(a);"), { source: wgsl.trim() });\n}\n');
    await expect(runPieceCommand([file])).rejects.toThrow(/^piece\.ts:2: WGSL: no mxi \| return mxi\(a\);$/);
    await fs.writeFile(file, 'const size = {};\nexport const settings = { form: { size: size.a.b } };\nexport function draw() {}\n');
    await expect(runPieceCommand([file])).rejects.toThrow(/^piece\.ts:2: Cannot read .* \| export const settings/);
  }, 60_000);

  it.skipIf(!hasFfmpeg)('puts only the film in out/', async () => {
    const { dir, file, graph } = await project(`export const settings = { canvas: { size: [120, 150] }, form: { size: 0.3, ink: '#112233' } };\nexport const film = { seconds: 0.5, fps: 12 };\n${DRAW}`);
    await runPieceCommand([file, 'v1'], { workerEntry });
    expect(await fs.readdir(path.join(dir, 'out'))).toEqual(['v1.mp4']);
    expect(JSON.parse(await fs.readFile(graph, 'utf8')).timeline).toMatchObject({ start: 0, end: 5, fps: 12 });
  }, 60_000);
});
