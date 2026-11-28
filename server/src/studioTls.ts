import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';

/**
 * Opt-in HTTPS for Studio: a remote browser on a LAN or tailnet name gets a
 * secure context, so the isolation headers give it wasm-vips (studioStatic.ts).
 * Certificates are supplied, never generated (`tailscale cert <name>` writes a
 * pair). Plain http stays the default.
 */
export interface StudioTlsFiles { readonly cert: string; readonly key: string }
export interface StudioTlsOptions { readonly https?: boolean; readonly tlsCert?: string; readonly tlsKey?: string }

/**
 * The certificate and key paths, or undefined for plain http. On for `--https`,
 * `CASCADE_STUDIO_HTTPS=1`, or whenever a file is named (`--tls-cert`,
 * `--tls-key`, `CASCADE_STUDIO_TLS_CERT`, `CASCADE_STUDIO_TLS_KEY`); flags win
 * over the environment. One of the pair, or none, is an error, never a silent
 * fall back to http.
 */
export function resolveStudioTls(options: StudioTlsOptions, env: NodeJS.ProcessEnv = process.env): StudioTlsFiles | undefined {
  const cert = options.tlsCert ?? (env.CASCADE_STUDIO_TLS_CERT || undefined);
  const key = options.tlsKey ?? (env.CASCADE_STUDIO_TLS_KEY || undefined);
  const flag = options.https === true || ['1', 'true', 'yes', 'on'].includes((env.CASCADE_STUDIO_HTTPS ?? '').trim().toLowerCase());
  if (!flag && cert === undefined && key === undefined) return undefined;
  if (!cert || !key) throw new Error('HTTPS needs both a certificate and a key: --tls-cert <file> --tls-key <file> (or CASCADE_STUDIO_TLS_CERT and CASCADE_STUDIO_TLS_KEY). On a tailnet, `tailscale cert <name>.<tailnet>.ts.net` writes both.');
  return { cert: path.resolve(cert), key: path.resolve(key) };
}

/** Reads and checks the pair: a missing file, bad PEM or mismatched key is one readable error. */
export function loadStudioTls(files: StudioTlsFiles): { readonly cert: Buffer; readonly key: Buffer } {
  const read = (label: string, file: string) => {
    try { return fs.readFileSync(file); } catch (error) { throw new Error(`cannot read the TLS ${label} ${file}: ${(error as Error).message}`); }
  };
  const loaded = { cert: read('certificate', files.cert), key: read('key', files.key) };
  try { tls.createSecureContext(loaded); } catch (error) {
    throw new Error(`the TLS certificate and key do not load together (${files.cert}, ${files.key}): ${(error as Error).message}`);
  }
  return loaded;
}
