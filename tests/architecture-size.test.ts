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
// The runtime.ts split these raises were waiting on landed on 2026-11-28 (round 4 wave 4):
// runtime.ts went from 2,827 to about 1,780 lines across six files, and the dead-code,
// sharp-loader and hash cleanups beside it paid for the module headers, so the split
// itself is line-neutral (105,199 measured; the ceiling stays 105,200). The raises
// therefore no longer expire with it: the next real cut is items 9, 17 and 20 of the
// round 4 plan (the compat engine, 46 importers). Every raise below is dated; the commits
// that raised without a `Ratchet-Raise:` trailer are listed in CHANGELOG.md (Unreleased).
// Raised 98,100 → 98,441 on 2026-11-26 for node aliases (round 3 A3).
// Raised 98,441 → 98,600 on 2026-11-26 for `cascade return` and `open --lock`
// (Cairn creative bench asks 3 and lock=).
// Raised 98,600 → 99,000 on 2026-11-26 for `cascade cache ls|clear`, `context.graphFile`
// and the Cache node's upstream skip (Marcus, cloud-volumes p47).
// Raised 99,000 → 99,400 on 2026-11-26 for `cascade.core.Cache` itself (key arithmetic,
// the host store, the skip pre-pass; Marcus, cloud-volumes p47).
// Raised 99,400 → 99,700 on 2026-11-26 for the channel nodes (Split, Merge, Invert,
// Feather; general-purpose image editing).
// Raised 99,700 → 100,300 on 2026-11-27 for the `anim` library (Keyframes, Ease, Wiggle,
// TextAnimate, Sequence; unified node library round 4).
// Raised 100,300 → 101,700 on 2026-11-27 for `cascade sweep`, `cascade look`, ContactSheet
// growth, Measure and Diff (unified node library round 1).
// Raised 101,700 → 103,000 on 2026-11-27 for the video and audio libraries (unified node
// library round 3).
// Raised 103,000 → 103,700 on 2026-11-27 for the gen library (Model, Blender; unified node
// library round 5).
// Raised 103,700 → 103,900 on 2026-11-27 for video Frames, alias ports and Crop units and
// rotate (unified node library lane D2).
// Raised 103,900 → 104,000 on 2026-11-28 for the pixel kernel interface and the 8-bit
// LUT and row-copy kernels (round 4 lane A, items 9 and 10).
// Raised 104,000 → 104,400 on 2026-11-28 for the libvips kernels (Resize, Transform, Blur,
// Feather, Composite on sharp; round 4 lane A, item 11).
// Raised 104,400 → 104,500 on 2026-11-28 for the wasm-vips browser kernels and the plan
// shared with sharp (vipsPlan.ts; round 4 lane A, item 11b).
// Raised 104,500 → 104,700 on 2026-11-28 for video fusion (lazy clips, video/fuse.ts; round 4
// item 14) and the shared media helpers (builtins/media.ts, item 17).
// Raised 104,700 → 105,100 on 2026-11-28 for the automatic per-node cache (autoCache.ts,
// the store's LRU trim and watch hashes; round 4 lane B, item 13).
// Raised 105,100 → 105,200 on 2026-11-28 after merging lanes A, C and B (measured 105,147).
// Raised 105,200 → 105,300 on 2026-11-28 for ioBound lanes (scheduler I/O lane limit, stage
// pool widening; measured 105,289).
// Raised 105,300 → 105,450 on 2026-11-28 for the cache-hit final file and parallel saves
// (round 5 cache lane).
// Raised 105,450 → 105,550 on 2026-11-28 for CPU lanes (node concurrency apart from the Python
// lanes, one-shot stage limiter; round 5 parallel lane).
// Raised 105,550 → 105,670 on 2026-11-28 for Studio cross-origin isolation and precompressed
// assets (round 5 studio lane).
// Raised 105,670 → 105,971 on 2026-11-28 for the band-kernel worker pool and the Noise kernel
// (round 5 noise lane; simplex.ts moved to tests/fixtures, which offsets 95 lines).
// Raised 105,971 → 106,100 on 2026-11-28 for node-path overhead cuts (parallel chunk hashing,
// cache writer lanes; round 5 overhead lane; measured 106,071 with all round 5 lanes merged).
// Raised 106,100 → 106,200 on 2026-11-28 for the GPU upload helper (uploadPixels, +73 lines;
// round 5 dawn lane).
// Raised 106,200 → 106,250 on 2026-11-28 for opt-in Studio https (studioTls.ts, flags on
// studio and serve; measured 106,236).
// Raised 106,250 → 107,000 on 2026-11-28 for GPU run fusion (runtime planner and image runner,
// Dawn pixel backend, --gpu-runs; measured 106,898).
// Raised 107,500 → 108,000 on 2026-11-28 for merging round 8 (subnet cache + CLI preflight and run outputs; measured 107,559).
// Raised 108,500 → 108,750 on 2026-12-15 for Editor mode in Studio (editorMode.ts, the Editor
// panel, ParameterRow, dock group hiding; measured 108,710).
// Raised 108,750 → 109,750 on 2026-12-16 for merging the editor declaration keys (viewport, objects,
// shortcuts, theme, storage, help) and the Viewer's param camera (orbit/pan/dolly, view presets,
// bookmarks, lock); measured 109,652 with both merged.
// Lowered 109,750 → 109,349 on 2026-12-16 (r11 lane E: Canvas/ColorPicker duplicates merged,
// legacy shell binding factory deleted; measured 109,349 on ec6a304 + lane E).
// 2026-12-16 r11 lane D, expires 2027-01-31: raised 109,349 → 109,363 (+14) for the stage cache
// output arguments (stageCache.ts +12) and the --no-cache help lines (+2); measured 109,363.
// 2026-12-16 r11 lane B, expires 2027-01-31: raised 109,363 → 109,372 (+9) for hashing small
// working images on the thread pool (headlessIo.ts); measured 109,372 with lanes B, D and E merged.
// 2026-12-16 r11 lane C, expires 2027-01-31: raised 109,372 → 109,587 (+215) for the Vignette band
// kernel, box-bounded shape Masks and --gpu-runs Mask absorption; measured 109,587 with B–E merged.
// 2026-12-16 editor step 5, expires 2027-01-31: raised 109,587 → 109,650 (+63) for published
// selects, visibleWhen rows, cycle shortcuts and the wider params panel; measured 109,642 (Marcus's pick).
// 2026-12-16 editor step 6, expires 2027-01-31: raised 109,650 → 110,230 (+580) for the
// cross-origin Open Studio session handover; measured 110,217 (Marcus's pick).
// 2026-12-16 full editor, expires 2027-01-31: raised 110,230 → 114,043 (+3,813) for object lists,
// handles, crops, progressive refine, the project panel and parameter exchange; measured 114,043
// (Marcus: "ignore the code ceiling for now - implement this fully").
// 2026-12-16 Pulse Volume in the editor, expires 2027-01-31: raised 114,043 → 114,220 (+177) for
// camera rigs, handle writes, number-or-blank rows, list counts, exact previews and playback; measured
// 114,220 (same instruction).
// 2026-12-16 panel builder and studio --base, expires 2027-01-31: raised 114,220 → 117,100 (+2,880)
// for the drag-and-drop Build panel and the frozen Studio under a subpath; measured 117,051
// (Marcus's pick; standing yes to lift it for any build that passes everything else).
// 2026-12-16 scripted buttons and linked controls, expires 2027-01-31: raised 117,100 → 117,520 (+420)
// for editor.buttons / editor.links (evaluator, checks, Studio panel and exported page); measured 117,512
// (Marcus's standing yes above).
// 2026-12-16 Canvas Step 0a, expires 2027-01-31: raised 117,520 → 117,761 (+241) for @cascade/canvas
// (the scan now includes packages/canvas/src; CanvasHost, Studio host, package index and types);
// measured 117,761 (Marcus's standing yes above).
// 2026-12-16 timeline frame cache, expires 2027-01-31: raised 117,520 → 117,949 (+429) for the Studio
// frame cache, the Realtime and Sequential playback modes and the cached bar on the ruler; measured
// 117,949 (Marcus's standing yes above).
// 2026-12-16 both merged: raised to the measured 118,201 (the two raises, plus 11 where they meet and for loading layout on use).
// 2026-12-16 Gallery mode: raised to the measured 118,402 (the Gallery view and its groups, the export's
// thumbnails and --mode, and View > Gallery as the way back; Marcus's standing yes above).
// 2026-12-16 Studio | Editor switch and bolder graph: raised 118,201 → 118,260 (+59) for the two-segment
// switch, its action helper and the graph ink tokens; measured 118,260 (Marcus's standing yes above).
// 2026-12-16 Viewer Fill, expires 2027-01-31: raised 118,201 → 118,493 (+292) for Fill and Original
// (fillFrame.ts, FillView.svelte, the frame inside the picture in pictureRect, the cook key on the
// frame cache); measured 118,493 (Marcus's standing yes above).
// 2026-12-17 canvas Link module, expires 2027-01-31: raised 118,753 → 118,966 (+213) for Links on line
// annotations (contracts link.ts, canvas link.ts, the label and marks in LineAnnotationUI, Graph read/write);
// measured 118,966 (Marcus's standing yes above).
// 2026-12-17 node version pins, expires 2027-01-31: raised 118,966 → 119,076 (+110) for name@N
// resolution (runtime nodeVersions.ts, server nodeVersions.ts resolver, definition `version`, the
// ProjectRoot/compile/CLI call sites); measured 119,076 (Marcus's standing yes above).
// 2026-12-17 Canvas Step 0, expires 2027-01-31: raised 119,076 → 119,313 (+237) for cascade.core.Thread and the
// canvas seams (node renderers by type, theme tokens, readOnly, mountCanvas); measured 119,313
// (Marcus's standing yes above).
// 2026-12-17 Gallery preset tiers, expires 2027-01-31: raised 119,313 → 119,362 (+49) for the preset
// tier fields and isCorePreset, galleryTiers, and the core/Experiments grid in GalleryView; measured 119,362.
// 2026-12-17 slim package, expires 2027-01-31: raised 119,710 → 120,201 (+491) for the code editor package
// (packages/code-editor, codeEditorHost.ts), serve-time compression (studioStatic.ts CompressionCache) and
// the vendor lookup for optional wasm-vips (vendorAssets.ts); measured 120,201 (Marcus's standing yes above).
// 2026-12-17 derivative gaps, expires 2027-01-31: raised 120,201 → 120,274 (+73) for derivative-scoped node
// writes (ProjectRoot.writableNodeModuleDir, routes/nodes.ts), the derivative stamp on exports and the frozen
// /api/derivatives answer, derivative nodes/ in the node watcher and `derivative=` in `cascade open`;
// measured 120,274 (Marcus's standing yes above).
// 2026-12-17 git env scrub, expires 2027-01-31: raised 120,274 → 120,283 (+9): server/src/git.ts drops
// GIT_DIR and the other repo-locating variables a git hook exports, so auto-commit always lands in the
// project it is given (a pre-push verify had the temp test projects commit into Cascade); measured 120,283.
// 2026-12-21 node sources, expires 2027-01-31: raised 120,294 → 120,480 (+186): cascade.json `nodes.from`
// (server/src/nodeSources.ts: breadth-first sources with a realpath cycle guard), its manifest parsing,
// absolute imported layers in nodeVersions/ProjectRoot with read-only refusal, watcher, CLI runtime, aliases,
// exports and `help node` across layers; measured 120,480 (Marcus's standing yes above).
// 2026-12-25 solid meshes part 1, expires 2027-01-31: raised 120,504 → 122,090 (+1,586) for Box, Sphere, Tube,
// Torus, Grid, the 3D transform, Normal and MeshCheck (runtime geometry/{solids,transform3d,normals,faces,meshCheck}.ts
// and builtins/geo/solid*.ts); measured 121,990 (Marcus's standing yes above).
// 2026-12-25: 122,470 for the solid kernel and Boolean node (measured 122,378).
// 2026-12-25: 122,520 for v, up and orient under a 3D transform (measured 122,488).
// 25 Dec: measured 122,613 with Boolean attributes, groups and flush joins.
// 25 Dec: 122,710 for the solid kernel in static exports (measured 122,673).
// 25 Dec: 122,770 for `alsoAccepts` ports and the merged Transform (measured 122,748).
// 25 Dec: 122,900 for Copy to Points in 3D (measured 122,884).
// 25 Dec: 123,250 for shaded faces in `renderScene` (measured 123,203).
// 25 Dec 2026: 124,000 for annotation and node-colour editing (edit/annotations.ts, its CLI and MCP rows).
// 25 Dec 2026: 124,300 for the Group and Delete nodes (measured 124,279).
// 25 Dec 2026: 125,230 for the Attribute, AttributePromote, AttributeTransfer and Resample nodes (measured 125,205).
// 25 Dec 2026: 125,850 for the Fuse, Clean, FillHoles, Connectivity and Measure nodes (measured 125,825).
// 25 Dec 2026: 127,000 for the layout score, its search and `layoutDocument` (runtime layout/, edit/layoutDocument.ts).
// 25 Dec 2026: 127,100 for `cascade graph layout`, the layout score in `cascade check` and the edit warning (src/cli/layoutReport.ts).
// 25 Dec 2026: 127,150 for `cascade node caption`, a comment beside the output dots (measured 127,142).
// 26 Dec 2026: 128,420 for the PolyExtrude, Revolve, Mirror and Clip nodes (measured 128,390).
// 26 Dec 2026: 129,400 for the Sweep, Subdivide, Scatter and Mountain nodes (measured 129,373).
// 26 Dec 2026: 130,200 for the Model File node, STL, OBJ and GLB import (measured 130,172).
// 26 Dec 2026: 130,900 for the Bend, Twist, Taper and Ray nodes (measured 130,853).
// 26 Dec 2026: 131,850 for the Reduce and Remesh nodes (measured 131,812).
// 26 Dec 2026: 131,950 for the For Each loop container: its lookup, the shared loop pass and the contract docs (measured 131,890).
// 26 Dec 2026: 132,100 for the For Each piece splitter, geometry/pieces.ts (measured 132,076).
// 26 Dec 2026: 132,300 for For Each's context.each, the piece node's read, the per-piece pass and its load checks (measured 132,255).
// 26 Dec 2026: 132,400 for the For Each and Piece nodes (measured 132,382).
// 26 Dec 2026: 132,550 for adding, wiring and moving nodes in loops from the CLI, and Studio's nesting (measured 132,495 before Studio).
// 26 Dec 2026: 132,600 for the runtime options a host needs to run a loop: per-node capabilities and a supplied texture store (measured 132,575).
// 26 Dec 2026: 132,800 for Studio scheduling a loop box and its contents as one unit.
// 26 Dec 2026: 133,000 for Studio handing a loop box to the runtime (measured 132,913).
// 26 Dec 2026: 133,300 for the rest of Feedback in Studio (measured 133,011), with room for For Each there.
// 26 Dec 2026: 133,400 for the open-canvas Loop, Loop Piece and Loop End in the runtime (measured 133,344).
// 26 Dec 2026: 133,500 for loops nested in a block: whole boxes in a body, and each Loop Piece reading its own Loop (measured 133,408).
// 26 Dec 2026: 133,600 for a Loop added with its whole block, and loop layout that reports faults for Studio (measured 133,510).
// 26 Dec 2026: 133,750 for Studio finding the open-canvas loop blocks and cooking each as one unit (measured 133,631 before the cook).
// 26 Dec 2026: 134,000 for the area behind an open loop (measured 133,871) and for showing refused wires.
// 26 Dec 2026: 134,700 for choosing which pass of a loop to look at in Studio, control included.
// 26 Dec 2026: 134,850 for the volume type in the geometry contract (measured 134,796).
// 26 Dec 2026: 135,100 for every geometry node carrying a volume or refusing it.
// 26 Dec 2026: 135,600 for turning a solid into a volume and a volume back into a solid (measured 135,514).
// 26 Dec 2026: 135,750 for MeshToVolume and VolumeToMesh as nodes.
// 26 Dec 2026: 136,500 for VolumeReshape and VolumeSmooth, and for cutting finely divided hollow solids (measured 136,384).
// 26 Dec 2026: 137,000 for VolumeCombine: joining distance volumes, and reading one grid on another.
// 26 Dec 2026: 137,200 for our own volume mesher in place of the solid kernel's (measured 137,094).
// 26 Dec 2026: 137,800 for ConvertVolume and PointsToVolume.
// 26 Dec 2026: 138,100 for packed copies in the contract and the geometry functions (measured 137,957).
// 26 Dec 2026: 138,400 for Studio and the player saying what they do with packed copies.
// 26 Dec 2026: 138,900 for Pack on CopyToPoints, and Unpack.
// 26 Dec 2026: 139,150 for Studio drawing packed copies, or their boxes (measured 139,047).
// 26 Dec 2026: 139,500 for loops that reuse the results of unchanged pieces (measured 139,441).
// 26 Dec 2026: 140,000 for how loop values and errors cross to a worker (measured 139,890).
// 26 Dec 2026: 140,400 for loops in Studio split into plan, run and publish, and run in a worker.
// 26 Dec 2026: 140,900 for a loop worker that can be stopped, shows a chosen pass and reuses unchanged pieces.
// 26 Dec 2026: 141,200 for the graphics-card renderer of shaded faces.
// 26 Dec 2026: 141,650 for the graphics-card renderer's lines, dots and grid.
// 26 Dec 2026: 141,900 for the 3D view drawing on the graphics card.
// 26 Dec 2026: 142,100 for packed copies on the graphics card.
// 26 Dec 2026: 142,250 for Studio drawing packed copies on the graphics card (measured 142,183).
// 26 Dec 2026: 142,350 for lines cut at the camera, and limits the graphics card sets itself (measured 142,314).
// 26 Dec 2026: 142,550 for bringing a picture back from the graphics card (measured 142,510).
// 26 Dec 2026: 142,600 for nodes that can use the graphics card when there is one (measured 142,568).
// 26 Dec 2026: 142,700 for Render drawing on the graphics card, keyed by how it drew (measured 142,679).
// 26 Dec 2026: 142,800 for the player and exported editors drawing on the graphics card (measured 142,755).
// 26 Dec 2026: 142,900 for the lights of a scene shading Render's picture (measured 142,893).
// 26 Dec 2026: 142,950 for the lights of a scene in the 3D view (measured 142,901).
// 26 Dec 2026: 143,000 for the Scene and Light nodes in Studio.
// 26 Dec 2026: 143,250 for materials and smooth normals under lights.
// 28 Dec 2026: 143,275 for the level limit of the layout score and its bounds for wires that run up (measured 143,266).
// Lowered 143,250 → 142,693 on 28 Dec 2026: theme colours written once, legacy-dynamic and five old colour helpers out.
// 28 Dec 2026: 143,300 for geometry checks as indexed loops, one per array type.
// 28 Dec 2026: 142,758 after round 12 landed (measured), with the lines above together.
// 30 Dec 2026: 143,916 for step 1, work cannot be lost: whole films, missing-frame checks, restore hints, saves and undo that keep the file, one checked save path (measured).
// 30 Dec 2026: 143,231 for the ground shadow, the Camera that fits a scene and Commons nodes in node search.
// 30 Dec 2026: 144,476 for step 2, every render is right: package versions and node code in every cache key, finals that cook, wrong values that fail, identical sweep variants named, `parity --json` that fails when outputs differ (measured).
// 31 Dec 2026: 145,045 for cache entries replaced safely while other processes read and write them (measured).
// 31 Dec 2026: 145,400 for naming every input a cached result cannot be checked against (measured).
// 31 Dec 2026: 145,513 for finals that reuse a result whose files are all known, and say why when they cook (measured).
// 31 Dec 2026: 146,376 for `cascade piece` (one file of settings and a draw function) and `cascade edit --look` (measured).
// 31 Dec 2026: 146,487 for notices: what a node says of its result, kept with it and told again from the cache (measured).
// 31 Dec 2026: 146,535 for the command line showing notices: once per command, in the JSON, and from render workers (measured).
// 31 Dec 2026: 146,609 for Studio keeping what a node says beside the outputs it is about, loops included (measured).
// 31 Dec 2026: 146,683 for notices over the picture in Studio's viewer and on the web player's console (measured).
// 31 Dec 2026: 146,692 for Studio files read and written inside loops, with a signal `fetch` takes (measured).
// 31 Dec 2026: 146,395 for the reuse order and five recipes in the guide every new project gets (measured).
// 31 Dec 2026: 146,614 for ranked node search, and the closest existing nodes shown with a new one (`why` in its definition) (measured).
// 31 Dec 2026: 146,949 with the lines above together.
const SOURCE_LINES_CEILING = 146_949;

/** Over the limit on main on 2026-11-06 (19 files). */
const KNOWN_LARGE_FILES = [
  'packages/canvas/src/Canvas.svelte',
  'src/editor/Inspector.svelte',
  'src/nodes/Node.ts',
  'src/nodes/Graph.ts',
  'src/App.svelte',
  'src/editor/Viewer.svelte',
  'src/player/editor.ts',
  'packages/canvas/src/NodeUI.svelte',
  'src/editor/dockview/dockview-store.svelte.ts',
  'src/editor/NodePanel.svelte',
  'src/editor/panels/AgentPanel.svelte',
  'src/editor/components/ColorPicker.svelte',
  'src/editor/CodeEditor.svelte',
  'packages/runtime/test/runtime.test.mjs',
  'src/cli/projectRuntime.ts',
  'packages/runtime/src/edit/graphEditor.ts',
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
