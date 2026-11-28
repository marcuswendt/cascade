/**
 * Opt-in HTTPS for Studio: a remote browser on a LAN or tailnet name gets a
 * secure context, so the isolation headers give it wasm-vips. Plain http stays
 * the default (JS kernels). The browser proof needs a real tailnet certificate
 * and is not run in CI.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { ProjectRoot } from '../server/src/project.js';
import { startServer } from '../server/src/index.js';
import { parseStudioArgs } from '../server/src/cliCommands.js';
import { parseServeArgs, studioArgs } from '../server/src/serve/command.js';
import { loadStudioTls, resolveStudioTls } from '../server/src/studioTls.js';

const roots: string[] = [];
const servers: Server[] = [];
let nextPort = 39_000 + (process.pid % 1_000);

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })));
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const temp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-https-'));
  roots.push(root);
  return root;
};

function selfSigned(dir: string, name: string): { cert: string; key: string } | undefined {
  const cert = path.join(dir, `${name}.crt`);
  const key = path.join(dir, `${name}.key`);
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  } catch { return undefined; }
  return { cert, key };
}

// Made once for the file (afterEach removes the per-test temp roots).
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-https-certs-'));
afterAll(() => { fs.rmSync(certDir, { recursive: true, force: true }); });
const pair = selfSigned(certDir, 'studio');
const withOpenssl = pair ? it : it.skip;

function get(port: number, url: string, ca: Buffer): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    https.get({ host: '127.0.0.1', port, path: url, ca, servername: 'localhost' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    }).on('error', reject);
  });
}

describe('Studio https options', () => {
  it('parses --https, --tls-cert and --tls-key, and passes them through cascade serve', () => {
    expect(parseStudioArgs(['.', '--https', '--tls-cert', 'a.crt', '--tls-key=a.key'])).toMatchObject({ https: true, tlsCert: 'a.crt', tlsKey: 'a.key' });
    expect(parseStudioArgs(['.'])).not.toHaveProperty('https');
    expect(() => parseStudioArgs(['.', '--tls-cert'])).toThrow('--tls-cert requires a value');

    const { overrides } = parseServeArgs(['start', 'p', '--https', '--tls-cert', '/c/a.crt', '--tls-key', '/c/a.key']);
    expect(overrides).toMatchObject({ https: true, tlsCert: '/c/a.crt', tlsKey: '/c/a.key' });
    expect(studioArgs('/p', { port: 3030, fallbackHosts: [], trustedHosts: [], ...overrides }))
      .toEqual(['/p', '--no-open', '--port', '3030', '--https', '--tls-cert', '/c/a.crt', '--tls-key', '/c/a.key']);
  });

  it('is off by default, on for a flag, a named file or the environment, and never half on', () => {
    expect(resolveStudioTls({}, {})).toBeUndefined();
    expect(resolveStudioTls({ https: true, tlsCert: 'a.crt', tlsKey: 'a.key' }, {})).toEqual({ cert: path.resolve('a.crt'), key: path.resolve('a.key') });
    expect(resolveStudioTls({ tlsCert: 'a.crt', tlsKey: 'a.key' }, {})).toBeDefined();
    expect(resolveStudioTls({}, { CASCADE_STUDIO_TLS_CERT: 'e.crt', CASCADE_STUDIO_TLS_KEY: 'e.key' })).toEqual({ cert: path.resolve('e.crt'), key: path.resolve('e.key') });
    expect(resolveStudioTls({ tlsCert: 'flag.crt' }, { CASCADE_STUDIO_TLS_CERT: 'e.crt', CASCADE_STUDIO_TLS_KEY: 'e.key' })?.cert).toBe(path.resolve('flag.crt'));
    expect(() => resolveStudioTls({ https: true }, {})).toThrow(/tailscale cert/);
    expect(() => resolveStudioTls({}, { CASCADE_STUDIO_HTTPS: '1' })).toThrow('both a certificate and a key');
    expect(() => resolveStudioTls({ tlsCert: 'a.crt' }, {})).toThrow('both a certificate and a key');
  });

  it('reports a missing file or a mismatched pair as one readable error', () => {
    expect(() => loadStudioTls({ cert: '/nope/a.crt', key: '/nope/a.key' })).toThrow('cannot read the TLS certificate /nope/a.crt');
    if (!pair) return;
    const other = selfSigned(certDir, 'other');
    expect(() => loadStudioTls({ cert: pair.cert, key: other!.key })).toThrow('do not load together');
  });

  withOpenssl('serves https with the isolation headers on every response, and the API still same-origin only', async () => {
    const root = temp();
    fs.writeFileSync(path.join(root, 'index.cascade'), '{"nodes":[]}');
    const tls = loadStudioTls(pair!);
    const port = nextPort++;
    const server = startServer(new ProjectRoot(root), { port, tls, isolation: 'require-corp' });
    servers.push(server);
    await server.binding.ready;
    const health = await get(port, '/health', tls.cert);
    expect(health.status).toBe(200);
    expect(health.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(health.headers['cross-origin-embedder-policy']).toBe('require-corp');
    expect(health.headers['cross-origin-resource-policy']).toBe('cross-origin');
    const api = await get(port, '/api/build', tls.cert);
    expect(api.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(api.headers['cross-origin-embedder-policy']).toBe('require-corp');
    expect(api.headers['cross-origin-resource-policy']).toBeUndefined();
    // Plain http to the https port is not answered as Studio.
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });

  it('keeps plain http as the default, with the same headers', async () => {
    const root = temp();
    fs.writeFileSync(path.join(root, 'index.cascade'), '{"nodes":[]}');
    const port = nextPort++;
    const server = startServer(new ProjectRoot(root), { port, isolation: 'require-corp' });
    servers.push(server);
    await server.binding.ready;
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(health.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
  });
});
