/**
 * `assets.resolve` for the headless host: a Cairn asset address to a local file.
 *
 *   cairn:asset/<id>@v5    one version
 *   cairn:asset/<id>@latest, cairn:asset/<id>   the newest version
 *
 * It runs `cairn assets show <id> --json` and picks the version's file.
 *
 * UNVERIFIED SHAPE: when this was written no Cairn space held a piece to
 * inspect, so the JSON is read tolerantly rather than against a captured
 * sample. The asset may be the top-level object or under `asset`/`piece`;
 * `kind` is a string; `versions` is an array (or an object keyed `v1`, `v2`);
 * a version carries its number as `v`, `n`, `version`, `number` or `id` ("v5"
 * or 5) and its file as `file`, `path`, `url` or `files[0]` (a string, or an
 * object holding one of those). A `file://` URL is accepted; an `http(s)` URL
 * and a relative path are refused with a message. If real output differs, fix
 * `parseAsset` and its fixtures in tests/cairn-assets.test.ts.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type RunCairn = (args: string[]) => Promise<string>;

export interface CairnVersion { readonly number: number; readonly file: string }
export interface CairnAsset { readonly id: string; readonly kind: string; readonly versions: readonly CairnVersion[] }
export interface CairnTarget { readonly id: string; readonly version: number | 'latest' }

const IMAGE_KINDS = new Set(['image']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.tif', '.tiff']);

export function parseAddress(address: string): CairnTarget {
  const match = /^cairn:asset\/([A-Za-z0-9_.-]+?)(?:@(latest|v?(\d+)))?$/.exec(String(address ?? '').trim());
  if (!match) throw new Error(`cascade: "${address}" is not a Cairn asset address (cairn:asset/<id>@v5, @latest, or cairn:asset/<id>)`);
  return { id: match[1]!, version: match[3] ? Number(match[3]) : 'latest' };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function versionNumber(entry: Record<string, unknown>, key?: string): number | null {
  for (const candidate of [entry.v, entry.n, entry.version, entry.number, entry.id, key]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    const digits = typeof candidate === 'string' ? /^v?(\d+)$/i.exec(candidate.trim()) : null;
    if (digits) return Number(digits[1]);
  }
  return null;
}

function fileOf(entry: Record<string, unknown>): string | null {
  const take = (value: unknown): string | null => {
    if (typeof value === 'string' && value) return value;
    const inner = asObject(value);
    return inner ? take(inner.file ?? inner.path ?? inner.url) : null;
  };
  const direct = take(entry.file) ?? take(entry.path) ?? take(entry.url);
  if (direct) return direct;
  return Array.isArray(entry.files) && entry.files.length ? take(entry.files[0]) : null;
}

export function parseAsset(json: unknown, id: string): CairnAsset {
  const root = asObject(json);
  const body = asObject(root?.asset) ?? asObject(root?.piece) ?? root;
  if (!body) throw new Error(`cairn assets show ${id}: output is not a JSON object`);
  const raw = body.versions;
  const entries: Array<[Record<string, unknown>, string | undefined]> = [];
  if (Array.isArray(raw)) {
    for (const item of raw) { const o = asObject(item); if (o) entries.push([o, undefined]); }
  } else {
    for (const [key, item] of Object.entries(asObject(raw) ?? {})) { const o = asObject(item); if (o) entries.push([o, key]); }
  }
  const versions: CairnVersion[] = [];
  for (const [entry, key] of entries) {
    const number = versionNumber(entry, key);
    const file = fileOf(entry);
    if (number !== null && file) versions.push({ number, file });
  }
  if (!versions.length) throw new Error(`cairn assets show ${id}: no version with a file in the output (expected versions[].file or .path)`);
  const kind = typeof body.kind === 'string' ? body.kind : '';
  return { id: typeof body.id === 'string' ? body.id : id, kind, versions };
}

/** The version's file as an absolute local path. */
export function localFile(file: string): string {
  if (/^file:\/\//i.test(file)) return fileURLToPath(file);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(file)) throw new Error(`cascade: Cairn gave a remote file (${file}); only local files are read`);
  if (!path.isAbsolute(file)) throw new Error(`cascade: Cairn gave a relative file path (${file}); expected an absolute one`);
  return file;
}

export interface CairnResolution { readonly source: string; readonly kind: string; readonly version: number }

/** Resolve an address with `run` standing for `cairn` (injectable for tests). */
export async function resolveCairnAddress(address: string, run: RunCairn = runCairn): Promise<CairnResolution> {
  const target = parseAddress(address);
  const out = await run(['assets', 'show', target.id, '--json']);
  let json: unknown;
  try { json = JSON.parse(out); } catch { throw new Error(`cairn assets show ${target.id}: output is not JSON`); }
  const asset = parseAsset(json, target.id);
  if (asset.kind && !IMAGE_KINDS.has(asset.kind)) {
    throw new Error(`cascade.image.CairnAsset: ${address} is a ${asset.kind} asset; only image assets are read for now`);
  }
  const picked = target.version === 'latest'
    ? asset.versions.reduce((a, b) => (b.number > a.number ? b : a))
    : asset.versions.find((v) => v.number === target.version);
  if (!picked) {
    throw new Error(`cascade: ${address} has no v${target.version} (versions: ${asset.versions.map((v) => `v${v.number}`).join(', ')})`);
  }
  const source = localFile(picked.file);
  if (!asset.kind && !IMAGE_EXTENSIONS.has(path.extname(source).toLowerCase())) {
    throw new Error(`cascade.image.CairnAsset: ${address} is a ${path.extname(source) || 'file without an extension'}; only image assets are read for now`);
  }
  return { source, kind: asset.kind || 'image', version: picked.number };
}

export const runCairn: RunCairn = (args) =>
  new Promise((resolve, reject) => {
    execFile('cairn', args, { maxBuffer: 16 * 1024 * 1024, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`cairn ${args.slice(0, 3).join(' ')} failed — ${(stderr || error.message).trim()} (is the cairn CLI on PATH?)`));
      else resolve(stdout);
    });
  });
