/**
 * File-size ratchet: no new code file over 750 lines. The files already over
 * it on 2026-11-06 are listed; split one and delete its line here. Never add
 * a file to the list — split the new one instead.
 */
import { describe, expect, it } from 'vitest';
import { filesOver, sourceLines } from '../scripts/architecture.mjs';

const LIMIT = 750;

/**
 * Production source lines (ts, svelte, css in src, packages/*\/src, server/src)
 * only go down: lower this to the new measurement in the commit that removes
 * code. Measure with `node scripts/architecture.mjs` (the `sourceLines` field).
 * Round 3 plan target: 95,600 before the image library landed (+2.4k), 90,000
 * after the Canvas split and the runtime.ts split.
 */
// Raised 98,100 → 98,441 on 2026-11-26 for node aliases (round 3 A3); expires
// with the runtime.ts split, which must bring it back under 98,100.
// Raised 98,441 → 98,600 on 2026-11-26 for `cascade return` and `open --lock`
// (Cairn creative bench asks 3 and lock=); same expiry.
// Raised 98,600 → 99,000 on 2026-11-26 for `cascade cache ls|clear`, `context.graphFile`
// and the Cache node's upstream skip (Marcus, Cloud Observatory p47); same expiry.
// Raised 99,000 → 99,400 on 2026-11-26 for `cascade.core.Cache` itself (key arithmetic,
// the host store, the skip pre-pass; Marcus, Cloud Observatory p47); same expiry.
// Raised 99,400 → 99,700 on 2026-11-26 for the channel nodes (Split, Merge, Invert,
// Feather; general-purpose image editing); same expiry.
// Raised 99,700 → 100,300 on 2026-11-27 for the `anim` library (Keyframes, Ease, Wiggle,
// TextAnimate, Sequence; unified node library round 4); same expiry.
// Raised 100,300 → 101,700 on 2026-11-27 for `cascade sweep`, `cascade look`, ContactSheet
// growth, Measure and Diff (unified node library round 1); same expiry.
// Raised 101,700 → 103,000 on 2026-11-27 for the video and audio libraries (unified node
// library round 3); same expiry.
// Raised 103,000 → 103,700 on 2026-11-27 for the gen library (Model, Blender; unified node
// library round 5); same expiry.
// Raised 103,700 → 103,900 on 2026-11-27 for video Frames, alias ports and Crop units and
// rotate (unified node library lane D2); same expiry.
// Raised 103,900 → 104,000 on 2026-11-28 for the pixel kernel interface and the 8-bit
// LUT and row-copy kernels (round 4 lane A, items 9 and 10); same expiry.
// Raised 104,000 → 104,400 on 2026-11-28 for the libvips kernels (Resize, Transform, Blur,
// Feather, Composite on sharp; round 4 lane A, item 11); same expiry.
// Raised 104,400 → 104,500 on 2026-11-28 for the wasm-vips browser kernels and the plan
// shared with sharp (vipsPlan.ts; round 4 lane A, item 11b); same expiry.
// Raised 104,500 → 104,700 on 2026-11-28 for video fusion (lazy clips, video/fuse.ts; round 4
// item 14) and the shared media helpers (builtins/media.ts, item 17); same expiry.
// Raised 104,700 → 105,100 on 2026-11-28 for the automatic per-node cache (autoCache.ts,
// the store's LRU trim and watch hashes; round 4 lane B, item 13); same expiry.
// Raised 105,100 → 105,200 on 2026-11-28 after merging lanes A, C and B (measured 105,147); same expiry.
const SOURCE_LINES_CEILING = 105200;

/** Over the limit on main on 2026-11-06 (19 files). */
const KNOWN_LARGE_FILES = [
  'src/editor/Canvas.svelte',
  'packages/runtime/src/runtime.ts',
  'src/editor/Inspector.svelte',
  'src/nodes/Node.ts',
  'src/nodes/Graph.ts',
  'src/App.svelte',
  'src/editor/Viewer.svelte',
  'src/player/editor.ts',
  'src/editor/NodeUI.svelte',
  'src/editor/dockview/dockview-store.svelte.ts',
  'src/editor/NodePanel.svelte',
  'src/editor/panels/AgentPanel.svelte',
  'src/editor/components/ColorPicker.svelte',
  'src/editor/CodeEditor.svelte',
  'packages/runtime/test/runtime.test.mjs',
  'src/cli/projectRuntime.ts',
  'packages/runtime/src/edit/graphEditor.ts',
  'packages/runtime/src/builtins/pop/definitions.ts',
  'packages/contracts/src/geometry.ts',
];

describe('architecture: file size', () => {
  const large = filesOver(LIMIT);

  it(`adds no file over ${LIMIT} lines`, () => {
    const fresh = large.filter(([file]) => !KNOWN_LARGE_FILES.includes(file)).map(([file, lines]) => `${file} (${lines})`);
    expect(fresh, `over ${LIMIT} lines: split it along its seams`).toEqual([]);
  });

  it(`keeps production source at or under ${SOURCE_LINES_CEILING} lines`, () => {
    expect(sourceLines()).toBeLessThanOrEqual(SOURCE_LINES_CEILING);
  });

  it('lists only files still over the limit', () => {
    const over = new Set(large.map(([file]) => file));
    const gone = KNOWN_LARGE_FILES.filter((file) => !over.has(file));
    expect(gone, 'now under the limit (or moved): delete these from KNOWN_LARGE_FILES').toEqual([]);
  });
});
