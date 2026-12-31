/**
 * A node inside a loop reads and writes files with the runtime's own abort
 * signal, which `fetch` refuses. `Request` checks it here as a browser does.
 */
import { afterEach, expect, it, vi } from 'vitest';

import { browserAssetCapability } from '@/nodes/definition/browserCapabilities';
import { MutableAbortSignal } from '../packages/runtime/src/runtimeAbort.js';

afterEach(() => { vi.unstubAllGlobals(); });

function serve(): Request[] {
  const asked: Request[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    asked.push(new Request(new URL(url, 'http://studio.test'), init));
    return Response.json({ path: 'assets/a.png' });
  });
  return asked;
}

it('reads and writes with the signal of a loop, and stops with it', async () => {
  const asked = serve();
  const signal = new MutableAbortSignal(() => {});
  await browserAssetCapability.read({ path: 'a.png' }, { signal });
  expect(await browserAssetCapability.write(new Uint8Array([1]), { suggestedName: 'a.png' }, { signal })).toEqual({ path: 'assets/a.png' });
  expect(asked.map(request => request.signal.aborted)).toEqual([false, false]);
  signal.abort('stop');
  expect(asked.map(request => request.signal.aborted)).toEqual([true, true]);
});

it('starts stopped when the loop already was', async () => {
  const asked = serve();
  const signal = new MutableAbortSignal(() => {});
  signal.abort('stop');
  await browserAssetCapability.read({ path: 'a.png' }, { signal });
  expect(asked[0].signal.aborted).toBe(true);
});
