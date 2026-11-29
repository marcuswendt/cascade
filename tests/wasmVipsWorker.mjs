// Entry for wasm-vips's pthread workers when the tests run under Bun (`mainScriptUrlOrBlob`, see wasmVipsNode.ts).
// Bun gives every worker web-style globals (postMessage, onmessage). wasm-vips's node build only wires
// worker_threads' parentPort when globalThis.postMessage is missing, so under Bun the thread handshake never
// completes and the first libvips evaluation blocks forever. Remove Bun's globals, then load the real module.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

delete globalThis.postMessage;
let handler = null;
Object.defineProperty(globalThis, 'onmessage', { configurable: true, get: () => handler, set: (fn) => { handler = fn; } });
const root = createRequire(import.meta.url).resolve('wasm-vips/vips.wasm').replace(/vips\.wasm$/, '');
await import(pathToFileURL(`${root}vips-node.mjs`).href);
