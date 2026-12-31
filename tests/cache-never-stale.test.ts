/**
 * A cached result is never stale: what makes a value is in its key (code, the
 * files it imports, package versions, wire order, Cascade itself), for the
 * automatic cache and for `cascade.core.Cache` alike. `--no-cache` leaves both
 * alone, and so does a final when anything behind a result is unknown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runGraph } from '@/cli/runner';
import { runCommand } from '@/cli/runCommand';
import { parseRenderArgs, renderGraph } from '@/cli/render';
import { parseSweepArgs, runSweep } from '@/cli/sweep';
import { keyCaches, type CacheNodeView } from '../packages/runtime/src/nodeCache';
import { createNodeCacheStore } from '@/cli/nodeCacheStore';

const NEVER = '1000000000';
const roots: string[] = [];
beforeEach(() => {
  // Only Cache nodes store, unless a test lowers this.
  vi.stubEnv('CASCADE_CACHE_MIN_MS', NEVER);
  vi.stubEnv('CASCADE_NO_CACHE', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const node = (log: string, imports: string, ports: string, body: string) => `
import fs from 'node:fs';
${imports}
export const definition = { apiVersion: 1, runsOn: 'portable', capabilities: [], ${ports} };
export async function execute(context) {
  const say = (text) => fs.appendFileSync(${JSON.stringify(log)}, context.nodeId + ' ' + text + '\\n');
  ${body}
}
`;
const OUT = `outputs: { out: { kind: 'data', type: 'any' } }`;

/** `make` (a helper file and a package) -> `keep` (a Cache) -> `show` (says the value it got, gives a picture). */
async function project(cache: Record<string, unknown> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-never-stale-')));
  roots.push(root);
  const log = path.join(root, 'calls.log');
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  put('calls.log', '');
  put('lib/lift.ts', 'export const lift = (x: number) => x + 1;\n');
  const tone = (version: string) => put('node_modules/@acme/tone/package.json', JSON.stringify({ name: '@acme/tone', version, type: 'module', exports: { './warm': './warm.js' } }));
  tone('1.0.0');
  put('node_modules/@acme/tone/warm.js', 'export const warm = 2;\n');
  put('nodes/Make/index.ts', node(log, `import { lift } from '../../lib/lift';\nimport { warm } from '@acme/tone/warm';`, `inputs: {}, ${OUT}`,
    `const out = lift(3) * warm; say(out); context.outputs.out.set(out);`));
  put('nodes/Show/index.ts', node(log, '', `inputs: { value: { kind: 'data', type: 'any', default: null } }, outputs: { image: { kind: 'data', type: 'image' } }, props: { n: { type: 'float', default: 0 } }`,
    `say(context.inputs.value); context.outputs.image.set('a.png');`));
  put('nodes/Join/index.ts', node(log, '', `inputs: { items: { kind: 'data', type: 'any', variadic: true } }, ${OUT}`,
    `const out = context.inputs.items.join('+'); say(out); context.outputs.out.set(out);`));
  put('nodes/Word/index.ts', node(log, '', `inputs: {}, ${OUT}, props: { word: { type: 'string', default: '' } }`, `context.outputs.out.set(context.props.word);`));
  await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ff0000' } }).png().toFile(path.join(root, 'a.png'));
  const file = path.join(root, 'g.cascade');
  const graph = (nodes: unknown[], connections: unknown[]) => fs.writeFileSync(file, JSON.stringify({ version: '0.2', nodes, connections }));
  const chain = (props: Record<string, unknown>) => graph(
    [{ id: 'make', module: 'project.Make' }, { id: 'keep', module: 'cascade.core.Cache', props }, { id: 'show', module: 'project.Show' }],
    [[['make', 0, 'out'], ['keep', 0, 'value']], [['keep', 0, 'value'], ['show', 0, 'value']]],
  );
  chain(cache);
  const kept = path.join(`${file}.cache`, 'keep');
  return {
    root, file, graph, chain, put, tone,
    run: () => runGraph({ file, json: true }),
    /** What the nodes said since the last call. */
    said: () => {
      const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
      fs.writeFileSync(log, '');
      return lines;
    },
    entries: () => (fs.existsSync(kept) ? fs.readdirSync(kept).sort() : []),
    /** Falsifies the only entry, so reading it shows. */
    poison: () => fs.writeFileSync(path.join(kept, fs.readdirSync(kept)[0]!, 'value.json'), '99'),
    held: () => fs.readFileSync(path.join(kept, fs.readdirSync(kept)[0]!, 'value.json'), 'utf8'),
  };
}
type Project = Awaited<ReturnType<typeof project>>;

const COOKED = ['make 8', 'show 8'];
const workerEntry = { script: path.resolve('src/cli/index.ts'), execArgv: ['--import', 'tsx'] };
const render = (made: Project, ...flags: string[]) =>
  renderGraph({ ...parseRenderArgs([made.file, '--frames', '1', '--workers', '1', '--out', path.join(made.root, 'out'), ...flags]), workerEntry, log: () => {} });
const sweep = async (made: Project, ...flags: string[]) => {
  const result = await runSweep(parseSweepArgs([made.file, 'show.n=1', '--out', path.join(made.root, 'out'), ...flags]));
  expect(result.cells.map((cell) => cell.error)).toEqual([undefined]);
};

/** Stores an entry, falsifies it, then checks that `act` neither read nor wrote it. */
async function bypasses(act: (made: Project) => Promise<unknown>, seed: (made: Project) => Promise<unknown> = (made) => made.run()) {
  const made = await project();
  await seed(made);
  expect(made.said()).toEqual(COOKED);
  made.poison();
  await act(made);
  expect(made.said()).toEqual(COOKED);
  expect([made.entries().length, made.held()]).toEqual([1, '99']);
}

describe('--no-cache and Cache nodes', () => {
  it('run and cook: neither read nor written, and the value is passed on', () =>
    bypasses((made) => runCommand(['run', made.file, '--no-cache', '--json'])), 60_000);

  it('sweep', () => bypasses((made) => sweep(made, '--no-cache')), 60_000);

  it('render: the workers inherit it', () => bypasses((made) => render(made, '--no-cache'), render), 60_000);

  it('a read-only Cache with nothing stored cooks its input, a rebuild one writes nothing', async () => {
    for (const mode of ['read-only', 'rebuild']) {
      const made = await project({ mode });
      await runCommand(['run', made.file, '--no-cache', '--json']);
      expect(made.said()).toEqual(COOKED);
      expect(made.entries()).toEqual([]);
    }
  }, 60_000);
});

describe('finals', () => {
  // `make` imports an npm package, which is not followed.
  it('render --final cooks', () => bypasses((made) => render(made, '--final'), render), 60_000);
  it('render --prores cooks', () => bypasses((made) => render(made, '--prores'), render), 60_000);
  it('sweep --final cooks, and leaves the switch as it was', () => bypasses(async (made) => {
    await sweep(made, '--final');
    expect([process.env.CASCADE_NO_CACHE, process.env.CASCADE_FINAL]).toEqual(['', undefined]);
  }), 60_000);

  /** `make` reads in.txt by a path only its code knows; everything behind it is known. */
  const known = async () => {
    const made = await project();
    made.put('in.txt', 'one');
    made.put('nodes/Make/index.ts', node(path.join(made.root, 'calls.log'), '', `inputs: {}, ${OUT}`,
      `const out = fs.readFileSync(${JSON.stringify(path.join(made.root, 'in.txt'))}, 'utf8'); say(out); context.outputs.out.set(out);`));
    return made;
  };
  it.each([
    ['render --final', render, ['--final']], ['render --prores', render, ['--prores']], ['sweep --final', sweep, ['--final']],
  ] as const)('%s uses a known result, cooks when its file changed, and --no-cache still cooks', async (_, act, flags) => {
    const made = await known();
    await (act === render ? render(made) : made.run());
    made.said();
    await act(made, ...flags);
    expect(made.said()).toEqual(['show one']);
    await act(made, ...flags, '--no-cache');
    expect(made.said()).toEqual(['make one', 'show one']);
    vi.stubEnv('CASCADE_NO_CACHE', '');
    made.put('in.txt', 'two');
    await act(made, ...flags);
    expect(made.said()).toEqual(['make two', 'show two']);
    // What the final stored serves the next one.
    await act(made, ...flags);
    expect(made.said()).toEqual(['show two']);
  }, 60_000);

  it('several workers: the frames a preview stored are the frames a final cooks, byte for byte', async () => {
    const made = await project();
    const log = path.join(made.root, 'calls.log');
    made.put('in.txt', '90');
    const picture = `{ kind: 'data', type: 'image' }`;
    made.put('nodes/Make/index.ts', node(log, `import { saveImage, cachePath } from 'cascade/io';`, `inputs: {}, outputs: { out: ${picture} }, props: { n: { type: 'float', default: 0 } }`, `
  const canvas = new OffscreenCanvas(64, 32);
  const pen = canvas.getContext('2d');
  const shade = pen.createLinearGradient(0, 0, 64, 32);
  shade.addColorStop(0, 'rgb(' + Number(fs.readFileSync(${JSON.stringify(path.join(made.root, 'in.txt'))}, 'utf8')) + ', 40, 200)');
  shade.addColorStop(1, '#fff');
  pen.fillStyle = shade;
  pen.fillRect(context.props.n * 3.3, 2, 30, 20);
  say(context.props.n);
  context.outputs.out.set(await saveImage(canvas, cachePath(context.nodeId, '.png')));`));
    made.put('nodes/Show/index.ts', node(log, '', `inputs: { value: ${picture} }, outputs: { image: ${picture} }`, `context.outputs.image.set(context.inputs.value);`));
    made.graph(
      [{ id: 'make', module: 'project.Make', props: { n: { value: 0, expression: '$F' } } }, { id: 'keep', module: 'cascade.core.Cache' }, { id: 'show', module: 'project.Show' }],
      [[['make', 0, 'out'], ['keep', 0, 'value']], [['keep', 0, 'value'], ['show', 0, 'value']]],
    );
    const frames = async (out: string, ...flags: string[]) => {
      const result = await render(made, '--frames', '1-6', '--workers', '3', '--node', 'show', '--out', path.join(made.root, out), ...flags);
      expect(result.files).toHaveLength(6);
      return result.files.map((file) => fs.readFileSync(path.resolve(made.root, file)).toString('base64'));
    };
    const all = [1, 2, 3, 4, 5, 6].map((n) => `make ${n}`);
    const preview = await frames('preview');
    expect(made.said().sort()).toEqual(all);
    expect(await frames('again')).toEqual(preview);
    const reused = await frames('final', '--final');
    expect(made.said()).toEqual([]);
    const cooked = await frames('cooked', '--final', '--no-cache');
    expect(made.said().sort()).toEqual(all);
    expect(new Set(cooked).size).toBe(6);
    expect(reused).toEqual(cooked);
    vi.stubEnv('CASCADE_NO_CACHE', '');
    // Hits and cooked frames in turn, on one worker: each frame is still its own.
    for (const name of fs.readdirSync(`${made.file}.cache/keep`).slice(0, 3)) fs.rmSync(`${made.file}.cache/keep/${name}`, { recursive: true });
    expect(await frames('mixed', '--final', '--workers', '1')).toEqual(cooked);
    expect(made.said()).toHaveLength(3);
    made.put('in.txt', '91');
    expect(await frames('changed', '--final')).not.toEqual(cooked);
    expect(made.said().sort()).toEqual(all);
  }, 60_000);

  it('a render says once per Cache node why it cooked, although several workers did', async () => {
    const made = await project();
    const lines: string[] = [];
    await renderGraph({ ...parseRenderArgs([made.file, '--frames', '1-4', '--workers', '2', '--final', '--node', 'show', '--out', path.join(made.root, 'out')]), workerEntry, log: (line) => lines.push(line) })
      .catch((error: Error) => { if (!/same file/.test(error.message)) throw error; });
    expect(lines.filter((line) => line.startsWith('Cache "keep"'))).toEqual([expect.stringContaining('the package @acme/tone')]);
  }, 60_000);

  it('a paid result is still kept: the second final does not make the call again', async () => {
    const made = await project();
    made.put('cascade.json', JSON.stringify({ libraries: ['gen'], writes: ['.cascade-cache'] }));
    made.graph(
      [{ id: 'call', module: 'cascade.gen.Model', props: { provider: 'mock', model: 'echo', inputs: { prompt: 'a cube' } } }, { id: 'show', module: 'project.Show' }],
      [[['call', 0, 'report'], ['show', 0, 'value']]],
    );
    await sweep(made, '--final');
    await sweep(made, '--final');
    const [first, second, ...rest] = made.said();
    expect([first, second, rest]).toEqual([expect.stringContaining('computed locally'), expect.stringContaining('cached result reused'), []]);
  }, 60_000);
  it('a render that is not a final still uses the cache', async () => {
    const made = await project();
    await render(made);
    made.said();
    await render(made);
    expect(made.said()).toEqual(['show 8']);
  }, 60_000);
});

/** Both caches: a Cache node over the change, then the automatic cache alone. */
describe.each(['Cache node', 'automatic'] as const)('the key, %s', (which) => {
  const setUp = async () => {
    const made = await project();
    if (which === 'automatic') {
      vi.stubEnv('CASCADE_CACHE_MIN_MS', '0');
      made.graph([{ id: 'make', module: 'project.Make' }], []);
    }
    return made;
  };
  const cooks = (made: Project) => made.said().filter((line) => line.startsWith('make')).length;

  it('holds while nothing changes', async () => {
    const made = await setUp();
    await made.run();
    await made.run();
    expect(cooks(made)).toBe(1);
  }, 60_000);

  it('changes with a helper file', async () => {
    const made = await setUp();
    await made.run();
    made.put('lib/lift.ts', 'export const lift = (x: number) => x + 2;\n');
    await made.run();
    expect(made.said().filter((line) => line.startsWith('make'))).toEqual(['make 8', 'make 10']);
  }, 60_000);

  it('changes with the version of an imported package', async () => {
    const made = await setUp();
    await made.run();
    made.tone('1.0.1');
    await made.run();
    expect(cooks(made)).toBe(2);
  }, 60_000);

  it('changes when two wires into one input change places', async () => {
    const made = await setUp();
    const wired = (first: string, second: string) => made.graph(
      [
        { id: 'a', module: 'project.Word', props: { word: 'a' } }, { id: 'b', module: 'project.Word', props: { word: 'b' } },
        { id: 'join', module: 'project.Join' },
        ...(which === 'automatic' ? [] : [{ id: 'keep', module: 'cascade.core.Cache' }]),
      ],
      [
        [[first, 0, 'out'], ['join', 0, 'items']], [[second, 0, 'out'], ['join', 0, 'items']],
        ...(which === 'automatic' ? [] : [[['join', 0, 'out'], ['keep', 0, 'value']]]),
      ],
    );
    wired('a', 'b');
    await made.run();
    await made.run();
    expect(made.said()).toEqual(['join a+b']);
    wired('b', 'a');
    await made.run();
    expect(made.said()).toEqual(['join b+a']);
  }, 60_000);
});

it('a Cache node key holds the Cascade version', async () => {
  const made = await project();
  await made.run();
  const stored = made.entries();
  vi.resetModules();
  vi.doMock('../server/src/stageCache.js', async (original) => ({ ...(await original<object>()), cascadeVersion: () => '999.0.0' }));
  try {
    const next = await import('@/cli/runner');
    await next.runGraph({ file: made.file, json: true });
  } finally {
    vi.doUnmock('../server/src/stageCache.js');
    vi.resetModules();
  }
  expect(made.said()).toEqual([...COOKED, ...COOKED]);
  // The old entry stays on disk; it only stops matching.
  expect(made.entries()).toEqual(expect.arrayContaining(stored));
  expect(made.entries()).toHaveLength(2);
}, 60_000);

it('a read-only Cache whose key has changed says why and how to store it again', async () => {
  const made = await project();
  await made.run();
  made.chain({ mode: 'read-only' });
  await made.run();
  made.put('lib/lift.ts', 'export const lift = (x: number) => x + 2;\n');
  await expect(made.run()).rejects.toThrow(/keep is read-only.*may have changed.*auto or rebuild/);
}, 60_000);

it('wires into different inputs are keyed by input name, not by the order they were drawn', async () => {
  const made = await project();
  const store = createNodeCacheStore(made.file);
  const view = (id: string, sources: CacheNodeView['sources']): CacheNodeView => ({ id, moduleId: `m.${id}`, props: {}, inputs: {}, seed: 0, sources, stateful: false });
  const key = async (names: string[]) => {
    const nodes = new Map([view('a', []), view('b', []), view('end', names.map((input) => ({ input, nodeId: input, output: 'out' })))].map((item) => [item.id, item]));
    return (await keyCaches(nodes, ['end'], store)).get('end')!.key;
  };
  expect(await key(['a', 'b'])).toBe(await key(['b', 'a']));
});
