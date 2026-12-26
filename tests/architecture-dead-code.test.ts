/**
 * Dead files and copied code, as ratchets. A source file nothing imports is
 * either an entry point (listed below, with what loads it) or dead. The
 * duplicated-lines ceiling only goes down: lower it to the new measurement
 * when a cleanup lands, never raise it.
 */
import { describe, expect, it } from 'vitest';
import { duplicatedLines, importGraph, unimportedFiles, unusedExports } from '../scripts/architecture.mjs';

/** Loaded by something other than an import: a build entry, an export-map
 *  entry or a bin. `main.ts` and `index.ts` files are entries by name. */
const ENTRY_POINTS = [
  'packages/contracts/src/schema.ts', // cascade/contracts/schema
  'packages/runtime/src/kernels/kernelWorker.ts', // worker thread of the band-kernel pool (new Worker in kernels/pool.ts; build entry in scripts/build-cli.mjs)
  'packages/kit/src/cli.ts', // cascade-kit bin
  'packages/kit/src/keys.ts', // @field/cascade-kit/keys
  'packages/kit/src/video.ts', // @field/cascade-kit/video
  'server/src/cli.ts', // server dev entry (npm --prefix server run dev)
  'server/src/runtime/net.ts', // cascade/net
  'server/src/runtime/shell.ts', // cascade/shell
  'src/nodes/definition/loopWorker.ts', // Studio's loop worker (new Worker in src/nodes/definition/loopThread.ts)
  'src/editor/viewport/gpu/viewRenderer.ts', // 26 Dec 2026: built ahead of the view that draws from it; goes once Studio loads it
  'src/player/editor.ts', // player build entry (scripts/build-cli.mjs)
  'src/player/embed.ts', // cascade/player
  'src/player/solids.ts', // player build entry, bundled by src/cli/solidExport.ts
];

/** Lines in a repeated 10-line window across src, packages and server/src.
 *  2,360 on 2026-11-06 before the formatter and dead components went; 1,421
 *  on 2026-11-07 once the class image library went. 373 on 2026-12-16 after
 *  r11 lane E merged the Canvas and ColorPicker duplicate blocks (681 on ec6a304). */
const DUPLICATED_LINES_CEILING = 373;

/** Value exports (functions, consts, classes) named in no other file, outside
 *  packages/kit (whether the kit is a public API is undecided). 154 on
 *  2026-11-26 before the cleanup. Only goes down: delete the export, or the
 *  function when nothing in its own file uses it either. 30 on 2026-11-28 before round 4 wave 4 un-exported the
 *  internal ones. The nine left are the public `cascade/io` and `cascade/image` surface that
 *  commons nodes import (loadFloats, context2d and the like): they stay until the image I/O
 *  host is one module. List them with
 *  `node scripts/architecture.mjs --unused`. */
const UNUSED_EXPORTS_CEILING = 9;

describe('architecture: dead code', () => {
  it('has no source file that nothing imports', () => {
    const dead = unimportedFiles(importGraph()).filter((file) => !ENTRY_POINTS.includes(file));
    expect(dead, 'nothing imports these: delete them, or list a real entry point with what loads it').toEqual([]);
  });

  it('lists only entry points that exist and are still unimported', () => {
    const unimported = new Set(unimportedFiles(importGraph()));
    expect(ENTRY_POINTS.filter((file) => !unimported.has(file))).toEqual([]);
  });

  it(`keeps unused value exports at or under ${UNUSED_EXPORTS_CEILING}`, () => {
    const unused = unusedExports().filter((entry: { kit: boolean }) => !entry.kit);
    expect(
      unused.length,
      `unused exports rose; delete the export (or the function): ${unused.map((entry: { file: string; name: string }) => `${entry.file} ${entry.name}`).join(', ')}`,
    ).toBeLessThanOrEqual(UNUSED_EXPORTS_CEILING);
  });

  it(`keeps duplicated lines at or under ${DUPLICATED_LINES_CEILING}`, () => {
    const { total, byFile } = duplicatedLines();
    const worst = Object.entries(byFile as Record<string, number>).sort((a, b) => b[1] - a[1]).slice(0, 8);
    expect(total, `duplicated lines rose; the most copied files: ${JSON.stringify(worst)}`).toBeLessThanOrEqual(DUPLICATED_LINES_CEILING);
  });
});
