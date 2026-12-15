/**
 * `cascade.gen.*`: the paid-call gate, the cache key and the mock provider
 * (no network: every effect is injected), plus Blender's command line and, when
 * Blender is installed, one real still.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  blenderArgs, checkBlenderPlan, combinedScript, framePaths, isMissingBlender, missingBlender, type BlenderPlan,
} from '../packages/runtime/src/builtins/gen/blender.js';
import { approvalCode, cacheKey, estimate, runModel, stableJson, type ModelIO, type ModelMode, type ModelRequest } from '../packages/runtime/src/builtins/gen/model.js';
import { httpFetch, readSharedEnvFile, setSharedEnvReader } from '../packages/runtime/src/builtins/gen/platform.js';
import { readSharedEnv } from '../src/cli/keyResolution.js';
import { builtinNodeRegistration } from '../packages/runtime/src/builtins/index.js';
import { undeclaredLibraryErrors } from '../packages/runtime/src/libraries.js';

function memoryIO() {
  const cache = new Map<string, string>();
  const written = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const io: ModelIO = {
    cacheGet: async (k) => cache.get(k) ?? null,
    cachePut: async (k, v) => { cache.set(k, v); },
    exists: async (p) => written.has(p),
    writeFile: async (p, b) => { written.set(p, b); },
    fetch: async (url) => { calls.push(url); throw new Error('network is off in tests'); },
    secret: async () => undefined,
    sleep: async () => {},
    now: () => 0,
  };
  return { io, cache, written, calls };
}

const world: ModelRequest = {
  provider: 'fal', model: 'minimax/h3-max/camera-controls', inputs: {}, params: { duration: 6, resolution: '768P' },
  images: [{ hash: 'a'.repeat(64), bytes: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' }], estimateUsd: 0,
};
const mode = (over: Partial<ModelMode> = {}): ModelMode => ({ enabled: false, approve: '', cacheMode: 'auto', timeoutMs: 1000, folder: '.cascade-cache/gen', ...over });

describe('Model: the paid gate', () => {
  it('disabled reports provider, model, estimate and the code, and makes no call', async () => {
    const { io, calls } = memoryIO();
    const out = await runModel(world, mode(), io);
    expect(out.called).toBe(false);
    expect(out.report).toMatch(/fal minimax\/h3-max\/camera-controls NOT called \(enabled is off\)/);
    expect(out.report).toContain('about $0.225');
    expect(out.report).toContain(`Approval code: ${out.code}`);
    expect(out.code).toMatch(/^[0-9a-f]{10}$/);
    expect(out.cache.state).toBe('off');
    expect(calls).toEqual([]);
  });
  it('enabled with the wrong or empty code still makes no call', async () => {
    const { io, calls } = memoryIO();
    expect((await runModel(world, mode({ enabled: true, approve: 'nope' }), io)).report).toMatch(/approve does not match/);
    expect((await runModel(world, mode({ enabled: true }), io)).cache.state).toBe('unapproved');
    expect(calls).toEqual([]);
  });
  it('enabled with the right code reaches the provider (and a missing key says so without a value)', async () => {
    const { io } = memoryIO();
    const { code } = await runModel(world, mode(), io);
    await expect(runModel(world, mode({ enabled: true, approve: code }), io)).rejects.toThrow(/no FAL_KEY for fal\. Set it in the environment/);
  });
  it('a changed setting needs a new code', async () => {
    const { io } = memoryIO();
    const a = await runModel(world, mode(), io);
    const b = await runModel({ ...world, params: { ...world.params, duration: 8 } }, mode(), io);
    expect(a.code).not.toBe(b.code);
  });
  it('names the fix for a wrong provider, model or cache mode', async () => {
    const { io } = memoryIO();
    await expect(runModel({ ...world, provider: 'openai' }, mode(), io)).rejects.toThrow(/Use one of: mock, fal, gemini, magnific, topaz/);
    await expect(runModel({ ...world, model: '' }, mode(), io)).rejects.toThrow(/fal needs a model/);
    await expect(runModel(world, mode({ cacheMode: 'fast' }), io)).rejects.toThrow(/Use one of: auto, read-only, rebuild/);
    await expect(runModel({ ...world, provider: 'topaz', images: [] }, mode(), io)).rejects.toThrow(/wire one into "images"/);
  });
});

describe('Model: polling', () => {
  it('first looks after 1 s, then backs off to 5 s', async () => {
    const { io } = memoryIO();
    const sleeps: number[] = [];
    let polls = 0;
    const reply = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0) });
    const wired: ModelIO = {
      ...io,
      secret: async () => 'test-key',
      sleep: async (ms) => { sleeps.push(ms); },
      fetch: async (url) => {
        if (url.startsWith('https://queue.fal.run/')) return reply({ status_url: 'https://status', response_url: 'https://result' });
        if (url === 'https://status') return reply({ status: ++polls >= 6 ? 'COMPLETED' : 'IN_PROGRESS' });
        return reply({ images: [] });
      },
    };
    const request = { ...world, images: [] };
    const { code } = await runModel(request, mode(), wired);
    await runModel(request, mode({ enabled: true, approve: code, timeoutMs: 600_000 }), wired);
    expect(sleeps).toEqual([1000, 2000, 4000, 5000, 5000]);
  });
});

describe('Model: polling', () => {
  it('checks again after 1 s, backs off to 5 s, and stops at once when the job completes', async () => {
    const { io } = memoryIO();
    const sleeps: number[] = [];
    let polls = 0;
    const reply = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body), arrayBuffer: async () => new ArrayBuffer(0) });
    io.secret = async () => 'key';
    io.sleep = async (ms) => { sleeps.push(ms); };
    io.fetch = (async (url: string) => {
      if (url.endsWith('/status')) { polls += 1; return reply({ status: polls < 8 ? 'IN_QUEUE' : 'COMPLETED' }); }
      return reply({ url: 'https://queue.fal.run/result', images: [] });
    }) as unknown as ModelIO['fetch'];
    // The submit answer names the status and result urls.
    const submit = io.fetch;
    io.fetch = (async (url: string, init?: unknown) => (url === 'https://queue.fal.run/m/x' ? reply({ status_url: 'https://q/status', response_url: 'https://q/result' }) : submit(url, init as never))) as unknown as ModelIO['fetch'];
    const { code } = await runModel(world, mode(), io);
    await runModel({ ...world, model: 'm/x' }, mode({ enabled: true, approve: (await runModel({ ...world, model: 'm/x' }, mode(), io)).code, timeoutMs: 600_000 }), io);
    expect(polls).toBe(8);
    expect(sleeps).toEqual([1000, 2000, 4000, 5000, 5000, 5000, 5000]);
    expect(code).toBeTruthy();
  });
});

describe('Model: cache key', () => {
  it('depends on image content and settings, not on enabled or approve, and not on key order', async () => {
    const base = await cacheKey(world);
    expect(await cacheKey({ ...world, params: { resolution: '768P', duration: 6 } })).toBe(base);
    expect(await cacheKey({ ...world, images: [{ ...world.images[0]!, hash: 'b'.repeat(64) }] })).not.toBe(base);
    expect(await cacheKey({ ...world, inputs: { prompt: 'x' } })).not.toBe(base);
    expect(await approvalCode(base)).not.toBe(base.slice(0, 10));
  });
  it('stableJson sorts keys', () => {
    expect(stableJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  });
  it('estimates: camera-controls by the second, an override wins, unknown says so', () => {
    expect(estimate(world).usd).toBe(0.225);
    expect(estimate({ ...world, estimateUsd: 1.5 }).usd).toBe(1.5);
    expect(estimate({ ...world, model: 'other/model' }).usd).toBeNull();
  });
});

describe('Model: mock provider and the cache', () => {
  const mock: ModelRequest = { provider: 'mock', model: 'echo', inputs: { prompt: 'a cube' }, params: { n: 1 }, images: [], estimateUsd: 0 };
  it('runs locally with no gate, writes a file, and a second cook is a cache hit', async () => {
    const { io, written, calls } = memoryIO();
    const first = await runModel(mock, mode(), io);
    expect(first.cache.state).toBe('computed');
    expect(first.called).toBe(false);
    expect(first.files).toHaveLength(1);
    expect(JSON.parse(new TextDecoder().decode(written.get(first.files[0]!)))).toMatchObject({ mock: true, inputs: { prompt: 'a cube' } });
    const second = await runModel(mock, mode(), io);
    expect(second.cache.state).toBe('hit');
    expect(second.report).toMatch(/cached result reused, no call, no cost/);
    expect(second.files).toEqual(first.files);
    expect(calls).toEqual([]);
  });
  it('a cached paid result is reused with the gate closed (a re-cook is free)', async () => {
    const { io } = memoryIO();
    await runModel(mock, mode(), io);
    // Seed the cache for the paid request the way a real call would leave it.
    const key = await cacheKey(world);
    await io.writeFile('.cascade-cache/gen/seed.mp4', new Uint8Array([1]));
    await io.cachePut(key, JSON.stringify({ response: { video: { url: 'x' } }, files: ['.cascade-cache/gen/seed.mp4'] }));
    const out = await runModel(world, mode(), io);
    expect(out.cache.state).toBe('hit');
    expect(out.files).toEqual(['.cascade-cache/gen/seed.mp4']);
  });
  it('read-only errors when nothing is cached, rebuild computes again', async () => {
    const { io } = memoryIO();
    await expect(runModel(mock, mode({ cacheMode: 'read-only' }), io)).rejects.toThrow(/nothing is cached for this call.*Set cacheMode to auto/);
    await runModel(mock, mode(), io);
    expect((await runModel(mock, mode({ cacheMode: 'rebuild' }), io)).cache.state).toBe('computed');
  });
});

describe('Model: library wiring', () => {
  it('is registered as cascade.gen.Model and refused when gen is not declared', () => {
    expect(builtinNodeRegistration('cascade.gen.Model')).toBeDefined();
    expect(builtinNodeRegistration('cascade.gen.Blender')).toBeDefined();
    expect(undeclaredLibraryErrors([{ id: 'm', module: 'cascade.gen.Model' }], []).join(' ')).toMatch(/gen/);
    expect(undeclaredLibraryErrors([{ id: 'm', module: 'cascade.gen.Model' }], ['gen'])).toEqual([]);
  });
});

describe('Blender: command line', () => {
  const plan: BlenderPlan = {
    blend: '', script: 'scenes/cube.py', params: { size: 2 }, frame: 1, frameStart: 0, frameEnd: 0, engine: 'BLENDER_WORKBENCH',
    width: 640, height: 360, format: 'PNG', folder: '.cascade-cache/gen/blender', name: 'cube', scriptPath: '.cascade-cache/gen/blender/cube-ab.py',
  };
  it('a still renders one frame; the script runs before the render args; params come last', () => {
    const args = blenderArgs(plan);
    expect(args.slice(0, 5)).toEqual(['-b', '--python-exit-code', '1', '--python', plan.scriptPath]);
    expect(args).toContain('-f');
    expect(args.slice(args.indexOf('--'))).toEqual(['--', '{"size":2}']);
    expect(framePaths(plan)).toEqual(['.cascade-cache/gen/blender/cube_0001.png']);
  });
  it('a range uses -s -e -a and lists every frame', () => {
    const range = { ...plan, blend: 'shots/a.blend', frameStart: 3, frameEnd: 5 };
    const args = blenderArgs(range);
    expect(args[1]).toBe('shots/a.blend');
    expect(args.join(' ')).toMatch(/-s 3 -e 5 -a/);
    expect(framePaths(range)).toHaveLength(3);
    expect(framePaths(range)[2]).toMatch(/cube_0005\.png$/);
  });
  it('wraps the script with cascade_params() and the render settings', () => {
    const text = combinedScript(plan, 'print(cascade_params())');
    expect(text).toContain('def cascade_params()');
    expect(text).toContain('resolution_x = 640');
    expect(text).toContain('"BLENDER_WORKBENCH"');
    expect(text.indexOf('print(cascade_params())')).toBeLessThan(text.indexOf('resolution_x'));
  });
  it('names the fix for a bad format, name, range or a missing Blender', () => {
    expect(() => checkBlenderPlan({ ...plan, format: 'GIF' })).toThrow(/Use one of: PNG, JPEG/);
    expect(() => checkBlenderPlan({ ...plan, name: 'a/b' })).toThrow(/file name stem/);
    expect(() => checkBlenderPlan({ ...plan, frameStart: 5, frameEnd: 2 })).toThrow(/before Start frame/);
    const message = missingBlender('blender', 'Command "blender" is not allowed').message;
    expect(message).toContain('"commands": { "blender": "blender" }');
    expect(message).toContain('/Applications/Blender.app/Contents/MacOS/Blender');
    expect(isMissingBlender('Command "blender" is not allowed.')).toBe(true);
    expect(isMissingBlender('Blender exited 1')).toBe(false);
  });
});

const BLENDER = ['/opt/homebrew/bin/blender', '/usr/local/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender'].find((p) => fs.existsSync(p));
/** An installed Blender that cannot start (a blocked first launch, a GPU hang) is skipped, not a failure: probe it for 20 s. */
function blenderStarts(): boolean {
  if (!BLENDER) return false;
  try { execFileSync(BLENDER, ['--version'], { stdio: 'pipe', timeout: 20_000 }); return true; } catch { return false; }
}
describe.skipIf(!blenderStarts())('Blender: a real still', () => {
  it('renders a cube script to a PNG with the generated command line', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-blender-'));
    const plan: BlenderPlan = {
      blend: '', script: '', params: { size: 2 }, frame: 1, frameStart: 0, frameEnd: 0, engine: 'BLENDER_WORKBENCH', width: 160, height: 90,
      format: 'PNG', folder: 'out', name: 'cube', scriptPath: 'cube.py',
    };
    fs.mkdirSync(path.join(dir, 'out'));
    fs.writeFileSync(path.join(dir, 'cube.py'), combinedScript(plan, 'import bpy\nbpy.data.objects["Cube"].scale = (cascade_params()["size"],) * 3'));
    execFileSync(BLENDER!, blenderArgs(plan), { cwd: dir, stdio: 'pipe', timeout: 120_000 });
    const png = fs.readFileSync(path.join(dir, framePaths(plan)[0]!));
    expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
  });
});

describe('gen platform: key store and abort signal', () => {
  it('hands fetch a real AbortSignal that follows the engine signal', async () => {
    const seen: unknown[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { signal?: unknown }) => { seen.push(init?.signal); return new Response('ok'); }) as typeof fetch;
    try {
      const listeners: Array<() => void> = [];
      const engine = { aborted: false, reason: undefined as unknown, addEventListener: (_t: 'abort', l: () => void) => { listeners.push(l); } };
      await httpFetch('https://example.test', { signal: engine });
      const signal = seen[0] as AbortSignal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
      engine.aborted = true; engine.reason = 'stop'; listeners.forEach((l) => l());
      expect(signal.aborted).toBe(true);
    } finally { globalThis.fetch = real; }
  });

  it('reads the shared key store from CASCADE_SHARED_ENV', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-shared-'));
    const file = path.join(dir, 'shared.env');
    fs.writeFileSync(file, 'GOOGLE_API_KEY=abc\n');
    const before = process.env.CASCADE_SHARED_ENV;
    process.env.CASCADE_SHARED_ENV = file;
    // The runtime has no reader of its own (it ships in browser bundles); the headless host installs one.
    setSharedEnvReader(undefined);
    expect(readSharedEnvFile()).toBeUndefined();
    setSharedEnvReader(() => readSharedEnv());
    try { expect(readSharedEnvFile()).toContain('GOOGLE_API_KEY=abc'); } finally { if (before === undefined) delete process.env.CASCADE_SHARED_ENV; else process.env.CASCADE_SHARED_ENV = before; }
    process.env.CASCADE_SHARED_ENV = path.join(dir, 'missing.env');
    try { expect(readSharedEnvFile()).toBeUndefined(); } finally { if (before === undefined) delete process.env.CASCADE_SHARED_ENV; else process.env.CASCADE_SHARED_ENV = before; }
  });

  it('keeps the shared key store path out of the runtime, which ships in browser bundles', () => {
    const source = fs.readFileSync(new URL('../packages/runtime/src/builtins/gen/platform.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/commons\/\.env|getBuiltinModule/);
  });
});
