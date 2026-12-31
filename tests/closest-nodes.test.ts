/**
 * A new node is shown next to what exists, and its definition can say why
 * that doesn't do (`why`). The notice informs: no exit code or JSON changes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateNodeDefinition } from '../packages/contracts/src/validate.js';
import { runGraphCommand } from '../src/cli/graphCommands.js';
import { findNode, formatNode } from '../src/cli/helpCommand.js';
import { runPieceCommand } from '../src/cli/piece.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', path.resolve('src/cli/index.ts'), ...args], { encoding: 'utf8' });

function project(manifest: object = {}): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-closest-')));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 't', ...manifest }));
  return root;
}

function writeNode(root: string, name: string, extra = ''): void {
  fs.mkdirSync(path.join(root, 'nodes', name), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', name, 'index.ts'), `
export const definition = {
  apiVersion: 1, runsOn: 'portable', label: '${name}', ${extra}
  inputs: { value: { kind: 'data', type: 'float', default: 0 } },
  outputs: { value: { kind: 'data', type: 'float' } },
} as const;
export function execute(context: any) { context.outputs.value.set(1); }
`);
}

/** Runs a graph command in process; gives what it warned. */
async function warned(...args: string[]): Promise<string> {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  warn.mockClear();
  await runGraphCommand(args, { json: false });
  return warn.mock.calls.flat().join('\n');
}

describe('why in a definition', () => {
  it('is optional text, printed by help node on one line', async () => {
    const base = { apiVersion: 1, runsOn: 'portable', inputs: {}, outputs: {} };
    const codes = (why?: unknown) => validateNodeDefinition(why === undefined ? base : { ...base, why }).map(({ code }) => code);
    expect(codes()).toEqual([]);
    expect(codes('Blur has no direction')).toEqual([]);
    expect(codes('  ')).toEqual(['definition/invalid-why']);
    expect(codes(3)).toEqual(['definition/invalid-why']);

    const root = project();
    writeNode(root, 'Smear', "why: `Blur has\n  no direction`,");
    writeNode(root, 'Plain');
    expect(formatNode((await findNode('project.Smear', root))!)).toContain('\nWhy it exists: Blur has no direction\n');
    expect(formatNode((await findNode('project.Plain', root))!)).not.toContain('Why it exists');
  });
});

describe('cascade node <Name>', () => {
  it('names the closest nodes, asks for why, and writes --why into the definition', async () => {
    const root = project();
    const plain = cli('node', 'ImageBlur', root);
    expect(plain.status).toBe(0);
    expect(plain.stdout).toMatch(/created project\.ImageBlur at .*\nClosest existing nodes to ImageBlur:\n(?: {2}\S+ {2}.+\n){1,3}Add why: '\.\.\.'/);
    expect(plain.stdout).not.toContain('  project.ImageBlur  ');
    expect((await findNode('project.ImageBlur', root))!.definition.why).toBeUndefined();

    const line = `Blur's "radius" costs $& and $1`;
    const told = cli('node', 'ImageSmear', root, '--why', line, '--json');
    expect(told.status).toBe(0);
    expect(JSON.parse(told.stdout)).toMatchObject({ ok: true });
    expect(told.stdout).not.toContain('Add why');
    expect((await findNode('project.ImageSmear', root))!.definition.why).toBe(line);

    expect(cli('node', 'Other', root, '--why').status).not.toBe(0);
    expect(fs.existsSync(path.join(root, 'nodes', 'Other'))).toBe(false);
  }, 60_000);

  it('prints no rows when nothing is close', () => {
    const { status, stdout } = cli('node', 'Zqxwv', project());
    expect(status).toBe(0);
    expect(stdout).not.toContain('Closest');
  }, 30_000);
});

describe('cascade node add', () => {
  it("speaks on the first use of the project's own node without why, and only then", async () => {
    const root = project();
    writeNode(root, 'ImageBlur');
    writeNode(root, 'Smear', "why: 'Blur has no direction',");
    const [first, second] = ['a', 'b'].map((name) => path.join(root, `${name}.cascade`)) as [string, string];
    await warned('graph', 'create', first);
    await warned('graph', 'create', second);

    const dry = await warned('node', 'add', first, 'project.ImageBlur', '--dry-run');
    expect(dry).toMatch(/Closest existing nodes to ImageBlur:\n {2}\S+/);
    const notice = await warned('node', 'add', first, 'project.ImageBlur');
    expect(notice).toBe(dry);
    expect(notice).toContain("project.ImageBlur is new: add why: '...'");
    expect(JSON.parse(fs.readFileSync(first, 'utf8')).nodes).toHaveLength(1);

    // Used already: in this graph, then in another one of the project.
    expect(await warned('node', 'add', first, 'project.ImageBlur')).not.toContain('is new');
    expect(await warned('node', 'add', second, 'project.ImageBlur')).not.toContain('is new');
    // Has why; built in.
    expect(await warned('node', 'add', first, 'project.Smear')).not.toContain('is new');
    expect(await warned('node', 'add', first, 'cascade.core.Null')).not.toContain('is new');
  }, 30_000);

  it('says nothing for an imported node', async () => {
    const library = project();
    writeNode(library, 'ImageBlur');
    const root = project({ nodes: { from: [`../${path.basename(library)}`] } });
    const graph = path.join(root, 'a.cascade');
    await warned('graph', 'create', graph);
    expect(await warned('node', 'add', graph, 'project.ImageBlur')).not.toContain('is new');
    expect(JSON.parse(fs.readFileSync(graph, 'utf8')).nodes).toHaveLength(1);
  });

  it('keeps --json valid with the notice in warnings, and check silent', () => {
    const root = project();
    writeNode(root, 'ImageBlur');
    const graph = path.join(root, 'a.cascade');
    expect(cli('graph', 'create', graph).status).toBe(0);
    const added = cli('node', 'add', graph, 'project.ImageBlur', '--json');
    expect(added.status).toBe(0);
    const envelope = JSON.parse(added.stdout);
    expect(envelope).toMatchObject({ ok: true, data: { changed: true } });
    expect(envelope.warnings.join('\n')).toContain('project.ImageBlur is new');
    const check = cli('check', graph);
    expect(check.status).toBe(0);
    expect(check.stdout + check.stderr).not.toMatch(/\bwhy\b/);
  }, 60_000);
});

describe('cascade piece', () => {
  const draw = (call: string) => `export const settings = { canvas: { size: [60, 60] }, form: { size: 0.5 } };
export function draw({ g, w, h, s }) { g.${call}(0, 0, w * s.form.size, h); }\n`;

  it('says it once, also when the first draw fails, and carries why into the definition', async () => {
    const root = project();
    const file = path.join(root, 'image-blur.ts');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const printed = () => log.mock.calls.splice(0).flat().join('\n');

    fs.writeFileSync(file, draw('fillRekt'));
    await expect(runPieceCommand([file])).rejects.toThrow(/fillRekt is not a function/);
    expect(printed()).toMatch(/^Closest existing nodes to ImageBlur:\n(?: {2}\S+ {2}.+\n){1,3}Add to image-blur\.ts: export const why = /);

    fs.writeFileSync(file, draw('fillRect'));
    await runPieceCommand([file]);
    expect(printed()).not.toMatch(/Closest|why/);

    fs.appendFileSync(file, "export const why = 'Blur has\\n no direction';\n");
    await runPieceCommand([file]);
    expect(printed()).not.toMatch(/Closest|why/);
    expect((await findNode('project.ImageBlur', root))!.definition.why).toBe('Blur has no direction');
  }, 60_000);

  it('does not ask for a why the file has', async () => {
    const file = path.join(project(), 'image-blur.ts');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.writeFileSync(file, `${draw('fillRect')}export const why = 'Blur has no direction';\n`);
    await runPieceCommand([file]);
    const text = log.mock.calls.flat().join('\n');
    expect(text).toContain('Closest existing nodes to ImageBlur:');
    expect(text).not.toContain('export const why');
  }, 60_000);
});
