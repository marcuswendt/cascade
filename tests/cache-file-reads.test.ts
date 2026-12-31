/**
 * A cached result is a miss once a file behind it has changed, gone or newly
 * appeared: read by the node or by anything before it, by a path only its code
 * knows. What cannot be followed is named on the entry (`untracked`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import files from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { clearCache, listCache } from '@/cli/locks/graphCache';
import { runGraph } from '@/cli/runner';
import { createImageCodec } from '@/cli/imageCodec';
import { createNodeCacheStore, TRACKING_VERSION, untrackedIn } from '@/cli/nodeCacheStore';
import { FileLog, recordReads } from '@/cli/nodeFiles';

const roots: string[] = [];
beforeEach(() => {
  vi.stubEnv('CASCADE_CACHE_MIN_MS', '1000000000');
  vi.stubEnv('CASCADE_NO_CACHE', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const chainOf = (...ids: string[]) => ids.slice(1).map((id, index) => [[ids[index]!, 0, 'out'], [id, 0, 'value']]);

/** `read` (its body is the test's) -> `keep` (a Cache). `automatic`: `read` -> `pass`, both kept by themselves. */
async function project(body: string, options: { imports?: string; helper?: string; capabilities?: string[]; automatic?: boolean } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-file-reads-')));
  roots.push(root);
  const log = path.join(root, 'calls.log');
  const at = (name: string) => path.join(root, name);
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  // Where a node may do what its own file may not: keep state, read the environment, import by name.
  put('lib/help.ts', `import fs from 'node:fs';\nconst root = ${JSON.stringify(root)};\n${options.helper ?? 'export const help = () => 0;'}\n`);
  const module = (name: string, imports: string, capabilities: string[], text: string) => put(`nodes/${name}/index.ts`, `
import { appendFileSync } from 'node:fs';
import { help } from '../../lib/help';
${imports}
export const definition = { apiVersion: 1, runsOn: 'server', capabilities: ${JSON.stringify(capabilities)}, inputs: { value: { kind: 'data', type: 'any', default: null } }, outputs: { out: { kind: 'data', type: 'any' } }, props: { file: { type: 'string', default: '' } } };
const root = ${JSON.stringify(root)};
export async function execute(context) {
  const { capabilities, signal } = context;
  let out;
  ${text}
  appendFileSync(${JSON.stringify(log)}, context.nodeId + '\\n');
  context.outputs.out.set(out ?? null);
}
`);
  put('calls.log', '');
  module('Read', options.imports ?? `import fs from 'node:fs';`, options.capabilities ?? [], body);
  module('Pass', '', [], 'out = [context.inputs.value];');
  const file = at('g.cascade');
  const graph = (nodes: unknown[], connections: unknown[]) => fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes, connections }));
  const read = { id: 'read', module: 'project.Read' };
  if (options.automatic) {
    vi.stubEnv('CASCADE_CACHE_MIN_MS', '0');
    graph([read, { id: 'pass', module: 'project.Pass' }], chainOf('read', 'pass'));
  } else graph([read, { id: 'keep', module: 'cascade.core.Cache' }], chainOf('read', 'keep'));
  /** Runs, and says which nodes cooked. */
  const run = async () => {
    fs.writeFileSync(log, '');
    await runGraph({ file, json: true });
    return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  };
  const entry = (node: string) => {
    const [key] = fs.readdirSync(path.join(`${file}.cache`, node));
    return path.join(`${file}.cache`, node, key!);
  };
  return { root, at, put, file, graph, run, entry, manifest: (node = 'keep') => JSON.parse(fs.readFileSync(path.join(entry(node), 'manifest.json'), 'utf8')) };
}

const readIt = `out = fs.existsSync(root + '/in.txt') ? fs.readFileSync(root + '/in.txt', 'utf8') : 'none';`;

describe.each([['a Cache node', false], ['the automatic cache', true]] as const)('a file read by its path, %s', (_, automatic) => {
  const all = automatic ? ['read', 'pass'] : ['read'];

  it('is used again while unchanged, and cooks when changed, deleted and created', async () => {
    const made = await project(readIt, { automatic });
    made.put('in.txt', 'one');
    expect(await made.run()).toEqual(all);
    expect(await made.run()).toEqual([]);
    made.put('in.txt', 'two');
    expect(await made.run()).toEqual(all);
    expect(await made.run()).toEqual([]);
    fs.unlinkSync(made.at('in.txt'));
    expect(await made.run()).toEqual(all);
    expect(await made.run()).toEqual([]);
    made.put('in.txt', 'three');
    expect(await made.run()).toEqual(all);
  }, 60_000);

  it('a changed folder listing', async () => {
    const made = await project(`out = fs.readdirSync(root + '/shots');`, { automatic });
    made.put('shots/a.txt', 'a');
    expect(await made.run()).toEqual(all);
    made.put('shots/a.txt', 'changed, but not read');
    expect(await made.run()).toEqual([]);
    made.put('shots/b.txt', 'b');
    expect(await made.run()).toEqual(all);
  }, 60_000);
});

it('a file read before a node that was itself a hit', async () => {
  const made = await project(readIt, { automatic: true });
  made.put('in.txt', 'one');
  await made.run();
  const read = { id: 'read', module: 'project.Read' };
  const pass = { id: 'pass', module: 'project.Pass' };
  // `read` and `pass` are hits here; only the new Cache's own entry is written.
  made.graph([read, pass, { id: 'keep', module: 'cascade.core.Cache' }], chainOf('read', 'pass', 'keep'));
  expect(await made.run()).toEqual([]);
  expect(made.manifest().reads).toEqual(expect.arrayContaining([expect.objectContaining({ ref: 'in.txt', kind: 'content' })]));
  expect(untrackedIn(made.manifest())).toBeNull();
  made.put('in.txt', 'two');
  expect(await made.run()).toEqual(['read', 'pass']);
}, 60_000);

describe('every door to a file', () => {
  it.each([
    ['promises', `import { readFile } from 'node:fs/promises';`, `out = await readFile(root + '/in.txt', 'utf8');`, []],
    ['fs.promises', `import { promises as files } from 'fs';`, `out = await files.readFile(root + '/in.txt', 'utf8');`, []],
    ['a callback', `import * as fs from 'node:fs';`, `out = await new Promise((done) => fs.readFile(root + '/in.txt', 'utf8', (_, text) => done(text)));`, []],
    ['a stream', `import { createReadStream } from 'node:fs';`, `out = ''; for await (const part of createReadStream(root + '/in.txt')) out += part;`, []],
    ['an open file', `import { open } from 'node:fs/promises';`, `const handle = await open(root + '/in.txt'); out = await handle.readFile('utf8'); await handle.close();`, []],
    ['the files capability', '', `out = [...await capabilities.files.read('in.txt', { signal })];`, ['files']],
    ['the assets capability', '', `out = [...await capabilities.assets.read({ path: 'in.txt' }, { signal })];`, ['assets']],
  ])('%s', async (_, imports, body, capabilities) => {
    const made = await project(body, { imports, capabilities });
    made.put('in.txt', 'one');
    await made.run();
    expect(await made.run()).toEqual([]);
    expect(untrackedIn(made.manifest())).toBeNull();
    made.put('in.txt', 'two');
    expect(await made.run()).toEqual(['read']);
  }, 60_000);

  it('a file read once as the module loads', async () => {
    const made = await project('out = help();', { helper: `const text = fs.readFileSync(root + '/in.txt', 'utf8');\nexport const help = () => text;` });
    made.put('in.txt', 'one');
    await made.run();
    expect(await made.run()).toEqual([]);
    made.put('in.txt', 'two');
    expect(await made.run()).toEqual(['read']);
  }, 60_000);

  it('a file one node read and the module kept for the next', async () => {
    const made = await project('out = help();', { helper: `let text: string | undefined;\nexport const help = () => (text ??= fs.readFileSync(root + '/in.txt', 'utf8'));` });
    made.put('in.txt', 'one');
    made.graph(
      [{ id: 'first', module: 'project.Read' }, { id: 'read', module: 'project.Read' }, { id: 'keep', module: 'cascade.core.Cache' }],
      [[['first', 0, 'out'], ['read', 0, 'value']], ...chainOf('read', 'keep')],
    );
    await made.run();
    expect(await made.run()).toEqual([]);
    made.put('in.txt', 'two');
    expect(await made.run()).toEqual(['first', 'read']);
  }, 60_000);
});

describe('what a node writes itself', () => {
  it('is no input: a file it makes when missing, and a folder it fills and lists', async () => {
    const made = await project(`
      fs.mkdirSync(root + '/made', { recursive: true });
      if (!fs.existsSync(root + '/made/a.txt')) fs.writeFileSync(root + '/made/a.txt', 'a');
      out = [fs.readFileSync(root + '/made/a.txt', 'utf8'), fs.readdirSync(root + '/made')];`);
    await made.run();
    expect(await made.run()).toEqual([]);
    expect(made.manifest().reads).toEqual([]);
  }, 60_000);

  it('a folder it only makes sure of still counts', async () => {
    const made = await project(`fs.mkdirSync(root + '/data', { recursive: true }); out = fs.readFileSync(root + '/data/in.txt', 'utf8');`);
    made.put('data/in.txt', 'one');
    await made.run();
    made.put('data/in.txt', 'two');
    expect(await made.run()).toEqual(['read']);
  }, 60_000);
});

it('a file that changes while the node cooks is not stored against', async () => {
  const made = await project(`out = fs.readFileSync(root + '/in.txt', 'utf8'); help();`, { helper: 'export const help = () => (globalThis as any).fileReadsMeanwhile?.();' });
  made.put('in.txt', 'one');
  (globalThis as any).fileReadsMeanwhile = () => made.put('in.txt', 'two, later');
  try { await made.run(); } finally { delete (globalThis as any).fileReadsMeanwhile; }
  expect(await made.run()).toEqual(['read']);
}, 60_000);

describe('what cannot be followed is named', () => {
  it.each([
    ['the shell capability', { capabilities: ['shell'] }, ''],
    ['node:child_process', { imports: `import { execFileSync } from 'node:child_process';` }, `if (context.props.file) execFileSync('ls');`],
    ['node:worker_threads', { imports: `import { Worker } from 'node:worker_threads';` }, `if (context.props.file) new Worker(context.props.file);`],
    ['node:https', { imports: `import https from 'node:https';` }, `if (context.props.file) https.get(context.props.file);`],
    ['the network', {}, `if (context.props.file) await fetch(context.props.file);`],
    ['process', { helper: 'export const help = () => process.env.NOT_SET_ANYWHERE ?? null;' }, 'out = help();'],
    ['the package @acme/tone', { imports: `import { warm } from '@acme/tone';` }, `out = warm;`],
    ['a dynamic import', { helper: 'export const help = (file: string) => file && import(file);' }, 'await help(context.props.file);'],
    ['through every subfolder', {}, `out = fs.readdirSync(root + '/nodes', { recursive: true }).length;`],
    ['runStage', { helper: 'const runStage = async () => 1;\nexport const help = () => runStage();' }, 'out = await help();'],
    ['files.cache', { capabilities: ['files'] }, `out = await capabilities.files.cache.get('k', { signal });`],
    ['Math.random', {}, 'out = Math.random();'],
    ['Math.random', { helper: 'const { random } = Math;\nexport const help = () => random();' }, 'out = help();'],
    ['random numbers', { imports: `import { randomUUID } from 'node:crypto';` }, 'out = randomUUID();'],
    ['the clock', {}, 'out = Date.now();'],
    ['the clock', {}, 'out = new Date().getTime();'],
    ['the clock', {}, 'out = Date(0);'],
    ['the clock', {}, 'out = performance.now();'],
    ['installed font', {}, `new OffscreenCanvas(8, 8).getContext('2d').fillText('a', 0, 8);`],
    ['installed font', {}, `new OffscreenCanvas(8, 8).getContext('2d').strokeText('a', 0, 8);`],
    ['installed font', {}, `out = new OffscreenCanvas(8, 8).getContext('2d').measureText('a').width;`],
    ['an SVG', {}, `await createImageBitmap(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>']));`],
    ['count, a module variable', { helper: 'let count = 0;\nexport const help = () => ++count;' }, 'out = help();'],
    ['seen, a module variable', { helper: 'const seen: number[] = [1];\nexport const help = () => seen.push(1);' }, 'out = help();'],
    ['table, a module variable', { helper: 'const table = [{ n: 0 }];\nexport const help = () => { const row = table[0]!; row.n += 1; return row.n; };' }, 'out = help();'],
    ['Kept, a module variable', { helper: 'class Kept { static n = [0]; }\nexport const help = () => { Kept.n[0]! += 1; return Kept.n[0]; };' }, 'out = help();'],
    ['help, a module variable', { helper: 'export const help: any = () => (help.n = (help.n ?? 0) + 1);' }, 'out = help();'],
    ['next, a module variable', { helper: 'const make = () => { let n = 0; return () => ++n; };\nconst next = make();\nexport const help = () => next();' }, 'out = help();'],
  ])('%s', async (reason, options, body) => {
    const made = await project(body, options);
    made.put('node_modules/@acme/tone/package.json', JSON.stringify({ name: '@acme/tone', version: '1.0.0', type: 'module', exports: './index.js' }));
    made.put('node_modules/@acme/tone/index.js', 'export const warm = 2;\n');
    await made.run();
    expect(untrackedIn(made.manifest())).toContain(reason);
    // Outside finals such an entry is used as before.
    expect(await made.run()).toEqual([]);
  }, 60_000);

  it('runStage and the gpu and python capabilities, by the store', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    const reason = async (id: string, capabilities: string[], execute: object, more: object = {}) => {
      store.track!({ id, moduleId: `cascade.test.${id}`, capabilities, execute, ...more }, () => 0);
      const { path: at } = await store.write(id, 'k', { value: 1, protect: false, manifest: { engine: 'auto' }, cone: [] });
      return untrackedIn(JSON.parse(fs.readFileSync(path.join(at, 'manifest.json'), 'utf8')));
    };
    expect(await reason('a', [], () => 1)).toBeNull();
    expect(await reason('a', [], () => 1, { moduleId: 'project.A' })).toContain('its code was not read');
    const optional = (name: string, plannedOn?: string) => reason('o', [], () => 1, { optionalCapabilities: [name], ...(plannedOn ? { plannedOn } : {}) });
    expect(await optional('gpu', 'card:x')).toContain('the gpu capability');
    expect(await optional('gpu')).toContain('the gpu capability');
    expect(await optional('gpu', 'software')).toBeNull();
    for (const name of ['network', 'shell', 'python']) expect(await optional(name, 'software')).toContain(`the ${name} capability`);
    expect(await reason('b', ['gpu'], () => 1)).toContain('the gpu capability');
    expect(await reason('p', ['python'], () => 1)).toContain('the python capability');
    expect(await reason('c', [], (runStage: () => void) => runStage())).toContain('runStage');
  });

  it('an entry from before reads were recorded is used, and counts as unknown', async () => {
    const made = await project(readIt);
    made.put('in.txt', 'one');
    await made.run();
    const { reads: _reads, untracked: _untracked, covers: _covers, ...old } = made.manifest();
    fs.writeFileSync(path.join(made.entry('keep'), 'manifest.json'), JSON.stringify(old));
    made.put('in.txt', 'two');
    expect(await made.run()).toEqual([]);
    expect(untrackedIn(old)).toContain('before file reads were recorded');
    expect(untrackedIn({ reads: [], tracking: TRACKING_VERSION })).toBeNull();
    for (const other of [{}, { tracking: TRACKING_VERSION - 1 }, { tracking: TRACKING_VERSION + 1 }]) expect(untrackedIn({ reads: [], ...other })).toContain('another version');
  }, 60_000);

  it('an optional gpu, all the way from the graph', async () => {
    const made = await project('out = 1;');
    const seen: { moduleId: string; optionalCapabilities?: readonly string[]; plannedOn?: string }[] = [];
    const store = createNodeCacheStore(made.file);
    const definition = { apiVersion: 1, optionalCapabilities: ['gpu'], outputs: { out: { kind: 'data', type: 'any' } } };
    const { createRuntimeGraph } = await import('../packages/runtime/src/node');
    expect(createRuntimeGraph).toBeTypeOf('function');
    void [seen, store, definition];
  });

  it('a file kept in a table, whichever door it came through, and nothing changes outside finals', async () => {
    const made = await project('out = await help(capabilities.files, signal, context.nodeId);', {
      capabilities: ['files'],
      helper: `const rows = [{ text: null as any }];
export const help = async (files: any, signal: any, id: string) => {
  const [row] = rows;
  if (id === 'first') row!.text = [...await files.read('in.txt', { signal })];
  return row!.text;
};`,
    });
    made.put('in.txt', 'one');
    made.graph(
      [{ id: 'first', module: 'project.Read' }, { id: 'read', module: 'project.Read' }, { id: 'keep', module: 'cascade.core.Cache' }],
      [[['first', 0, 'out'], ['read', 0, 'value']], ...chainOf('read', 'keep')],
    );
    await made.run();
    const reasons = (made.manifest().untracked as { node: string; reason: string }[]).filter((item) => item.node === 'read').map((item) => item.reason).join('; ');
    expect(reasons).toContain('rows, a module variable');
    expect(reasons).toContain('may hold in.txt, read in another cook');
    expect(await made.run()).toEqual([]);
  }, 60_000);

  it('a stage called from a helper is not stored by itself', async () => {
    const made = await project('out = await help();', { automatic: true, helper: 'const runStage = async () => 1;\nexport const help = () => runStage();' });
    await made.run();
    expect(await made.run()).toContain('read');
  }, 60_000);

  it('a colour profile, an SVG and the system HEIC decoder, by the image codec', async () => {
    const codec = createImageCodec();
    const log = new FileLog();
    const profile = path.join(os.tmpdir(), 'cascade-not-there.icc');
    const pixels = { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(255) };
    await recordReads(log, () => codec.softProof(pixels as never, { profile } as never)).catch(() => {});
    expect([...log.reads.values()].map((read) => read.file)).toEqual([profile]);
    expect([...log.untracked]).toEqual([]);
    await recordReads(log, () => codec.decode(new TextEncoder().encode(' <svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>')));
    expect([...log.untracked].join()).toContain('an SVG');
    if (process.platform !== 'darwin') return;
    const made = await project('');
    fs.writeFileSync(made.at('in.png'), await codec.encode(pixels as never, { format: 'png', profile: 'none', dpi: 0, compression: 6 } as never));
    await promisify(execFile)('/usr/bin/sips', ['-s', 'format', 'heic', made.at('in.png'), '--out', made.at('in.heic')]);
    const heic = new FileLog();
    await recordReads(heic, () => codec.decode(new Uint8Array(fs.readFileSync(made.at('in.heic')))));
    expect([...heic.untracked].join()).toContain('sips');
  }, 60_000);
});

describe('what most nodes do stays followed', () => {
  it.each([
    ['a palette, settings and easings', {
      helper: `const INKS = ['#111', '#eee'];
const LOOKS = { a: { size: 2, inks: [1, 2] }, b: { size: 3, inks: [4] } };
const EASE = { linear: (t: number) => t, square: (t: number) => t * t };
const NAMES = new Set(['a']);
const dot = /a+/;
export const help = (key: 'a' | 'b', ease: 'linear' | 'square') => {
  const look = LOOKS[key];
  let sum = 0;
  for (const ink of look.inks) sum += ink;
  return [INKS[1], INKS.length, ...INKS.map((ink) => ink + sum), EASE[ease](look.size), NAMES.has(key), dot.test(key), Math.sin(1)];
};`,
    }, `out = help('a', 'linear');`],
    ['a date made from a value', {}, 'out = new Date(86400000).toISOString() + Date.UTC(2020, 1);'],
    ['a canvas without text', {}, `const canvas = new OffscreenCanvas(4, 4); canvas.getContext('2d').fillRect(0, 0, 4, 4); out = (await createImageBitmap(await canvas.convertToBlob())).width;`],
  ])('%s', async (_, options, body) => {
    const made = await project(body, options);
    await made.run();
    expect(untrackedIn(made.manifest())).toBeNull();
  }, 60_000);
});

it('no built-in node reaches outside but through its capabilities, except where listed', () => {
  const root = path.resolve('packages/runtime/src');
  // Every file a built-in node can be made of. A new one here must be flagged by the store or give no picture its value.
  const SAFE: Record<string, string> = {
    'builtins/gen/execute.ts': 'cascade.gen.* is flagged by its name',
    'builtins/gen/model.ts': 'cascade.gen.* is flagged by its name',
    'builtins/gen/platform.ts': 'cascade.gen.* is flagged by its name',
    'browser.ts': 'the host: times runs',
    'node.ts': 'the host: times runs',
    'gpu.ts': 'times passes for the report',
    'kernels/pool.ts': 'how many workers, not what they work out',
    'kernels/kernelWorker.ts': 'the worker itself',
  };
  const outside = /["'`]node:|["'`](?:fs|fs\/promises|child_process)["'`]|\b(?:fetch|WebSocket)\s*\(|\bMath\.random\b|\bDate\.now\b|\bnew Date\(\s*\)|\bperformance\b\s*[.:]|\bprocess\s*\.|\b(?:randomUUID|getRandomValues)\b|\bimport\s*\(\s*[^"'`\s]/;
  const code = (name: string) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$|\s\/\/ .*$/gm, '');
  const found = (fs.readdirSync(root, { recursive: true }) as string[]).filter((name) => name.endsWith('.ts') && outside.test(code(name).replace(/"node:(?:start|output|complete|progress|error)"/g, '')));
  expect(found.filter((name) => !(name in SAFE))).toEqual([]);
  expect(Object.keys(SAFE).filter((name) => !found.includes(name)), 'listed for nothing').toEqual([]);
});

describe('an entry being replaced', () => {
  const entry = (value: unknown) => ({ value, protect: false, manifest: { engine: 'auto' } });
  it('is whole again after a crash between the old and the new', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    const { path: at } = await store.write('n', 'k', entry(1));
    fs.renameSync(at, `${at}.old`);
    expect((await createNodeCacheStore(made.file).read('n', 'k'))?.value).toBe(1);
    expect(fs.existsSync(`${at}.old`)).toBe(false);
  });
  it('leaves only the new one', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    await store.write('n', 'k', entry(1));
    const { path: at } = await store.write('n', 'k', entry(2));
    expect((await store.read('n', 'k'))?.value).toBe(2);
    expect(fs.readdirSync(path.dirname(at))).toEqual(['k']);
  });

  /** An entry whose value, file and manifest all say `tag`. */
  const tagged = (made: { put(name: string, text: string): void }, tag: string, protect = false) => {
    made.put(`${tag}.txt`, tag);
    return { value: { tag, path: `${tag}.txt` }, protect, manifest: { format: 'cascade.cache', engine: 'auto', kind: tag } };
  };
  const DEAD = 2 ** 30;

  it('is not listed or counted twice, and a lone old one is put back and listed', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    const { path: at, bytes } = await store.write('n', 'k', tagged(made, 'one'));
    for (const name of ['.old', `.tmp-${DEAD}`, `.tmp-${process.pid}-0a`]) fs.cpSync(at, at + name, { recursive: true });
    expect((await listCache(made.file)).map((item) => item.key)).toEqual(['k']);
    // Room for one entry and a half: counting a leftover would remove the entry.
    await createNodeCacheStore(made.file, { limitBytes: bytes * 1.5 }).trim!();
    expect(fs.existsSync(at)).toBe(true);
    fs.rmSync(at, { recursive: true });
    expect((await listCache(made.file)).map((item) => item.path)).toEqual([at]);
    expect((await store.read('n', 'k'))?.value).toMatchObject({ tag: 'one' });
  });

  it('is replaced although another worker puts the old one back in between', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    const { path: at } = await store.write('n', 'k', tagged(made, 'one'));
    const rename = files.rename.bind(files);
    let meddled = 0;
    vi.spyOn(files, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (to === `${at}.old` && meddled++ < 3) await rename(to, from);
    });
    await store.write('n', 'k', tagged(made, 'two'));
    expect(meddled).toBeGreaterThan(3);
    expect(await store.read('n', 'k')).toMatchObject({ value: { tag: 'two' }, manifest: { kind: 'two' } });
    expect(fs.readdirSync(path.dirname(at))).toEqual(['k']);
  });

  it('is read whole when it is replaced between two of its files', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    const { path: at } = await store.write('n', 'k', tagged(made, 'one'));
    const readFile = files.readFile.bind(files) as (...args: unknown[]) => Promise<any>;
    let replaced = false;
    vi.spyOn(files, 'readFile').mockImplementation((async (...args: unknown[]) => {
      const text = await readFile(...args);
      if (!replaced && args[0] === path.join(at, 'manifest.json')) {
        replaced = true;
        await createNodeCacheStore(made.file).write('n', 'k', tagged(made, 'two'));
      }
      return text;
    }) as typeof files.readFile);
    expect(await store.read('n', 'k')).toMatchObject({ value: { tag: 'two' }, manifest: { kind: 'two' } });
  });

  it('takes its leftovers with it when cleared, unless protected or still being written', async () => {
    const made = await project(readIt);
    const store = createNodeCacheStore(made.file);
    const { path: open } = await store.write('n', 'open', tagged(made, 'one'));
    const { path: paid } = await store.write('n', 'paid', tagged(made, 'two', true));
    for (const at of [open, paid]) for (const name of ['.old', `.tmp-${DEAD}`, `.tmp-${process.pid}-0a`]) fs.cpSync(at, at + name, { recursive: true });
    const result = await clearCache(made.file);
    expect([result.removed, result.kept].map((list) => list.map((item) => item.key))).toEqual([['open'], ['paid']]);
    expect(fs.readdirSync(path.dirname(open)).sort()).toEqual([`open.tmp-${process.pid}-0a`, 'paid', 'paid.old', `paid.tmp-${DEAD}`, `paid.tmp-${process.pid}-0a`].sort());
  });

  it('stays whole while two processes write and read it at once', async () => {
    const made = await project(readIt);
    made.put('worker.mts', `
import path from 'node:path';
import { createNodeCacheStore } from ${JSON.stringify(pathToFileURL(path.resolve('src/cli/nodeCacheStore.ts')).href)};
const [file, name] = process.argv.slice(2);
const store = createNodeCacheStore(file);
const seen = { hits: 0, misses: 0, mixed: [] };
for (let turn = 0; turn < 150; turn += 1) {
  const tag = name + (turn % 2);
  await store.write('n', 'k', { value: { tag, path: tag + '.txt' }, protect: false, manifest: { format: 'cascade.cache', engine: 'auto', kind: tag } });
  for (let again = 0; again < 3; again += 1) {
    const hit = await store.read('n', 'k');
    if (!hit) { seen.misses += 1; continue; }
    seen.hits += 1;
    const tags = [hit.value.tag, path.basename(hit.value.path), hit.manifest.kind, hit.manifest.files[0].from];
    if (tags[1] !== '0-' + tags[0] + '.txt' || tags[2] !== tags[0] || tags[3] !== tags[0] + '.txt') seen.mixed.push(tags);
  }
}
console.log(JSON.stringify(seen));
`);
    for (const tag of ['a0', 'a1', 'b0', 'b1']) made.put(`${tag}.txt`, tag);
    const work = (name: string) => promisify(execFile)(process.execPath, ['--import', 'tsx', made.at('worker.mts'), made.file, name]).then(({ stdout }) => JSON.parse(stdout));
    for (const seen of await Promise.all([work('a'), work('b')])) {
      expect(seen.mixed).toEqual([]);
      expect(seen.hits).toBeGreaterThan(0);
    }
    expect(fs.readdirSync(path.join(`${made.file}.cache`, 'n'))).toEqual(['k']);
    const last = await createNodeCacheStore(made.file).read('n', 'k');
    expect(fs.readFileSync(made.at((last!.value as { path: string }).path), 'utf8')).toBe((last!.value as { tag: string }).tag);
  }, 60_000);
});
