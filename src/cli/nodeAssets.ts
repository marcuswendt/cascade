/**
 * The `assets` capability for the headless host.
 *
 * `cascade.geo.SvgExport` declares `capabilities: ["assets"]` because an export
 * node whose file is optional is a node that silently does nothing. Only the
 * browser provided that capability (`src/nodes/definition/browserCapabilities.ts`,
 * over `/api/assets`), so the CLI supplied `shell` alone and the node failed at
 * run time with "requires the assets capability" — after `cascade validate` and
 * `cascade check` had both passed, since neither one executes anything.
 *
 * It writes through `cascade/io`'s bridge rather than inventing a second file
 * policy, so an asset obeys the two rules every other headless write obeys:
 * confined to `.cascade-cache/`, and content-addressed inside it. A node's
 * output is derived data a re-cook reproduces, and it does not belong beside
 * the source material.
 *
 * That means the path an asset comes back on differs between the two hosts —
 * `./assets/images/<name>` in the page, `.cascade-cache/<name>.<hash>.svg`
 * here — because the two hosts genuinely put the file in different places. The
 * capability's own contract is that the host decides where an asset lands, so
 * a node reading its `asset` output back through `read()` works either way;
 * anything that hard-codes the returned path would not, and nothing does.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AssetCapability, AssetRef } from '../../packages/contracts/src/index.js';
import type { ProjectRoot } from '../../server/src/project.js';
import { createIoBridge, settleProjectImages } from './headlessIo.js';
import { resolveCairnAddress, type RunCairn } from './cairnAssets.js';
import { noteRead, noteUntracked } from './fileReads.js';
import { createImageCodec } from './imageCodec.js';
import { solidKernel } from '../nodes/geo/manifoldKernel.js';

const CACHE_DIR = '.cascade-cache';

/** A suggested name reduced to one safe filename — never a path, never empty. */
export function assetFileName(suggested: string | undefined): string {
  const base = path.posix.basename(String(suggested ?? '').split('\\').join('/').trim());
  const safe = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return safe || 'asset.bin';
}

export function createNodeAssetCapability(project: ProjectRoot, options: { runCairn?: RunCairn } = {}): AssetCapability {
  const io = createIoBridge(project);
  // `codec`: TIFF/HEIC decode, encode with dpi and ICC, soft proof (sharp); see imageCodec.ts.
  return Object.assign(createAssets(project, io, options), { codec: createImageCodec(), solids: solidKernel });
}

function createAssets(project: ProjectRoot, io: ReturnType<typeof createIoBridge>, options: { runCairn?: RunCairn }): AssetCapability {
  return {
    async read(ref) {
      return io.read(ref.path);
    },

    async write(data, metadata): Promise<AssetRef> {
      const written = await io.write(`${CACHE_DIR}/${assetFileName(metadata.suggestedName)}`, data);
      return { path: written, ...(metadata.mediaType ? { mediaType: metadata.mediaType } : {}) };
    },

    // `cascade/image`'s `writeImage` hands an intermediate over as pixels:
    // the same file policy as `write`, through the bridge's fast PNG.
    async keepImage(pixels, metadata): Promise<AssetRef> {
      const written = await io.keep(`${CACHE_DIR}/${assetFileName(metadata.suggestedName)}`, pixels);
      return { path: written, mediaType: 'image/png' };
    },

    // And reads them back from memory while the run holds them.
    imagePixels(ref) {
      return io.pixels(String(ref.path));
    },

    // Files in a project folder by pattern (`shots/*.jpg`), natural order.
    // The folder goes through the same resolution as a read, so `cascade.json`
    // "reads" roots work and nothing else outside the project does.
    async list(pattern) {
      const normalized = pattern.split('\\').join('/').replace(/^\.\//, '');
      const slash = normalized.lastIndexOf('/');
      const dir = slash < 0 ? '' : normalized.slice(0, slash);
      const base = slash < 0 ? normalized : normalized.slice(slash + 1);
      const folder = project.resolveMedia(dir || '.');
      const match = new RegExp(
        `^${base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`,
        'i',
      );
      noteRead('list', folder);
      const entries = await fs.readdir(folder, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && !entry.name.endsWith('.partial') && match.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map((name) => (dir ? `${dir}/${name}` : name));
    },

    // A Cairn asset address to a readable file. Cairn's file lives outside the
    // project, which absolute paths may not reach, so it is copied once into
    // `.cascade-cache/cairn/` (content-addressed, like every other write) and
    // the node reads that copy by its project-relative path. No `reads` entry
    // is needed and no new path rule is opened.
    async resolve(address) {
      noteUntracked('a Cairn address, which can point at a newer version');
      const found = await resolveCairnAddress(address, options.runCairn);
      const ext = path.extname(found.source);
      const name = assetFileName(`${path.basename(found.source, ext)}-v${found.version}${ext}`);
      const written = await io.write(`${CACHE_DIR}/cairn/${name}`, await fs.readFile(found.source));
      return { path: written, source: found.source, kind: found.kind, version: found.version };
    },

    async resolveUrl(ref) {
      // A URL is read as a file, so an image still being written behind is waited for.
      await settleProjectImages(project);
      const full = project.resolveMedia(String(ref.path).replace(/^\.?\//, ''));
      noteRead('content', full);
      return { value: pathToFileURL(full).href, release: () => {} };
    },
  };
}
