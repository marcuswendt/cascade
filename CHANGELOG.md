# Changelog

Notable changes to Cascade. Newest first.

## 0.28.9 — 2027-01-01

### Changed

- Studio loads the geometry and particle node definitions after its first-paint bundle, as it already did for the other libraries. First-paint JS 990,558 → 970,905 bytes; the budget stays at 990,558.

### Fixed

- `cascade.video.Frame` gives the last frame of a clip, and `cascade.video.Frames` a time inside the last frame or past the end. ffmpeg found no frame there, wrote no file and reported no error, so the next node failed with ENOENT. Every other picture is unchanged.

## 0.28.8 — 2026-12-31

### Changed

- `cascade help node --search` (MCP `node_help`) takes a plain request, such as "slow down a movie", and lists the closest nodes, best first. It used to need every word to match. It ranks by how many of the words match, how rare they are and where they are found, compares word stems and knows common synonyms. At most 10 rows are printed per list, with a count of the rest; `--json` has them all. No rows means nothing is close. One word still finds every node whose text contains it.
- 47 built-in nodes have more everyday search tags ("dots" on Scatter, "brighter" on Levels).
- The guide every new project gets, `AGENTS.md` and `doc/PROJECT_AUTHORING.md` open with what exists first: a node, then existing nodes together, a setting, an option, one small new node, and `cascade piece` last. Five recipes use only built-in nodes.

### Added

- A node definition can hold `why`, one line on why existing nodes don't do. `cascade help node <type>` prints it. It is optional, and `cascade check` says nothing without it.
- A new node is shown next to what exists. `cascade node <Name>`, the first `cascade piece` of a file, and `cascade node add` (MCP `node_add`, `edit`) of a project's own node that no graph uses yet print up to three closest existing nodes, and ask for the `why` line when it is missing. Nothing is blocked and no exit code changes. `cascade node <Name> --why "<line>"` and `export const why = '...'` in a piece file write the line into the definition.

## 0.28.7 — 2026-12-31

### Added

- Nodes can say that a result is usable but not what was asked for, with `context.warn?.(message)`. The message is kept with the cached result and said again when that is used. Results stored by older versions stay silent. Pictures do not change.
- `cascade.geo.Render` uses it to say that a scene's lights or materials were not drawn, and why.
- Studio shows these messages over the picture in the viewer, for the viewed node and the nodes behind it, loops included.
- The command line prints each as `<node>: <message>`, once per command however many frames, cells or workers say it. `cascade run --json` lists them in `notices`; `cascade render --json` has them only in `warnings`.
- The web player and the exported editor print each once on the browser's console.
- `cascade/runtime` exports `NOTICE_CODE`, the code of the `diagnostic` event that carries a message.

### Changed

- `cascade.geo.Render` no longer writes its own console line about lights and materials. An app that embeds `cascade/runtime` hears nothing about them until it listens for `NOTICE_CODE` with `graph.subscribe`.

### Fixed

- In Studio, a node inside a loop that reads or writes a project file, such as `cascade.geo.Render`, no longer fails with "Failed to convert value to 'AbortSignal'".

## 0.28.6 — 2026-12-31

### Added

- `cascade piece <piece.ts> [v1] [--detail x,y]`: a whole piece in one file. The file exports plain `settings` and a `draw` function, and `film = { seconds, fps }` for a film. The command writes the project node and an ordinary graph beside the file, cooks, and leaves one JPEG of at most 40 KB with a 1:1 detail crop. A version name also writes `out/v1.png` or `out/v1.mp4`; only the newest version can be written again. Values set in the graph win over the file. An error names the line in the piece file, also for a shader.
- `cascade/piece`, the module the generated node imports. `draw` gets the canvas, the settings, the loop position, a seeded `random`, and `csv`, `image` and `shade` (a full-canvas WGSL picture).
- `cascade edit <graph> [operations.json | -] --look <id>[,<id>]`: apply the batch, cook only the named nodes and put their images on one labelled JPEG of at most 40 KB. It prints at most 5 lines, and exits 1 when a named node fails. Without operations it only cooks and looks.

## 0.28.5 — 2026-12-31

### Fixed

- A cached result is computed again when a file behind it has changed, gone or newly appeared, also when only a node's code knows the path (`node:fs`, `files`, `assets`, folder listings) and when the reading node comes earlier in the graph. A file a node writes itself does not count. Entries stored before this are used as they were.
- Each cache entry's `manifest.json` lists the files it was made from (`reads`), and names what could not be followed (`untracked`): shell, Python and GPU nodes, npm packages, the network, the environment. Such results are used as before, except in finals.
- `render --final`, `render --prores` and `sweep --final` use a cached result again when every file behind it is known and unchanged. When anything is unknown (an installed font, a shell or Python call, an npm package, an entry stored by an older version) they compute it, store nothing and leave the stored result alone. Each `cascade.core.Cache` node a final computes is named once, with the reason. `--no-cache` still computes everything.
- A cached result that comes out the same again is left in place instead of being replaced.
- Runs with `--gpu-runs` keep their own cache entries, because their pixels can differ by a level or two.
- An animation rendered again from cached results has the right picture in every frame. With a `cascade.core.Cache` node, each worker could repeat its first frame for all the frames after it. Previews had this up to 0.28.4, and finals up to 0.28.3 (seen in 0.27.0 and 0.28.3). A film made that way has to be rendered again; graphs without a Cache node gave the right frames in the same test.
- A crash while a cache entry is being replaced no longer loses it.

## 0.28.4 — 2026-12-30

### Changed

- The drawing libraries are fixed to exact versions, `@napi-rs/canvas` 1.2.1 and `sharp` 0.35.6, so the same graph draws the same with every install of this version. Up to now each install took the newest one. Against 1.0.8 and 0.35.4, text drawn with an installed font now gets the weight it asks for: 1.0.8 drew Helvetica Neue 500 as regular and every weight of Avenir Next as bold. That text can come out lighter, heavier or wider. Text with no usable font name gets another stand-in font. Text from a font file is the same. Lines, shapes and scaled images can move by a level or two of 255, and a node that traces a scaled image can turn that into a visibly different line.
- `cascade.geo.Render` draws a line seen exactly end-on as a dot, whatever the canvas library does with a line of no length.
- Films have the colours of their frames. `run --mp4`, `render` (preview, `--final`, `--prores`) and `cascade.video.Encode` made films with the older BT.601 colour conversion and did not say so, so players that assume BT.709, as most do for HD, showed reds too orange and greens too dark. They now use the BT.709 conversion and tag the film as BT.709, video range, with the sRGB tone curve the frames have. New films look different from films made before; the frames are the same.
- `cascade.video.PerFrame` makes its clip the same way, and makes it once more after upgrading.
- The `hevc-alpha` preset is tagged too; its colours were already right. It now needs an ffmpeg whose `hevc_videotoolbox` accepts the `ayuv` pixel format (tested with ffmpeg 9.1).
- A film that is already video (YUV) keeps its own pixels and tags when `cascade.video.Encode` writes it as H.264 or ProRes. One without tags stays without: Cascade does not guess.

### Fixed

- A cached result is computed again when what made it changed: the order of wires into one input, the version of an npm package a node imports, and, for `cascade.core.Cache`, the code of every node before it and the Cascade version. Every existing cache entry is computed once more; old entries stay on disk. A read-only Cache node whose key changed stops with an error until you store its value again with `auto` or `rebuild`.
- `--no-cache` also bypasses Cache nodes: they cook their input, pass it on and store nothing, read-only ones too.
- `render --final`, `render --prores` and `sweep --final` always cook, because files a node opens by path in its code are not tracked yet. Paid results are still kept.
- A value of the wrong kind fails and is named, instead of drawing a wrong picture. A colour typed on a list (`array`) used to pass `set`, `check`, `run` and `sweep`; now each says which node and port, what it expects and what it got. The same holds for `object`, `geometry`, `camera`, `light` and `scene`, and for what a node returns. Only the outer shape is looked at, and an empty value (`null`) still passes.
- `check` and `run` say once when a graph uses a type Cascade does not know (a project's own), because a wrong value of it cannot be caught. It never fails.
- `cascade sweep` warns when two or more variants are the same picture, pixel for pixel, and names them, in the text and in the manifest.
- `cascade render` on several workers no longer refuses two identical frames that come from the node cache ("wrote frames 0 and 1 to the same file"). A node that writes every frame to one fixed file is still refused.
- `cascade parity --json` exits 1 when outputs differ, an output is missing on one side, or a cook fails. It always exited 0 before, so a script had to read `data.ok`. The report is still in `data`, now beside `error`, and the envelope's own `ok` is false too.
- `cascade parity` reports an output that only Studio's path made; it was left out of the comparison.

## 0.28.3 — 2026-12-30

### Added

- Studio asks before it overwrites. When an agent, the command line or another window changed the open graph on disk, a save writes nothing and offers two choices: take theirs (yours is kept as a dated copy) or save yours as a copy. Every writer of a `.cascade` file, Studio and CLI, goes through the same check.
- `cascade check` names node files that were deleted from disk but are still in git, with the command that restores them.
- A shell run takes an optional `output`: the file is put in place only when the command succeeds.
- `cascade.geo.Render` can draw a soft shadow on the ground: `groundShadow` (0 to 1, 0 is off and the default) and `groundShadowSoftness`. The floor is at the lowest point of the shaded faces, and the shadow falls along the first distant light that points down, else straight down. It is the same on a graphics card and in software. Studio's live 3D view and the web player do not show it.
- `cascade.core.Camera` can fit a part in the picture: wire geometry or a scene to its new `frame` input, and set the space around it with `frameMargin`. The camera keeps its angle and moves; an orthographic one also gets its width. It fits each frame on its own, so a turntable seems to zoom.
- `cascade help node --search` (and `--category`, and MCP `node_help`) also lists matching Cascade Commons nodes the project has not added, marked as such, with the `git clone` command and the `cascade.json` key that add them. It needs no Commons checkout: the CLI carries a small index, generated from the public repository and checked at release. A new project's AGENTS.md tells agents to search before writing a node.

### Fixed

- Saving or undoing in Studio keeps every wire and field of the file, also around a node whose code is missing or broken, and fields Studio does not know.
- A film is replaced only by a finished one: a stopped or failed `--mp4`, `render` or `cascade.video.*` encode leaves the previous film as it was, and a half-written cache file is never reused.
- An encode refuses a missing or unreadable frame and names it, instead of making a shorter film. `cascade.video.Source` lists only extracted frames that exist.
- A stopped image sequence leaves a `<node>.partial` marker beside its frames.
- Dragging a node, and undo, count as unsaved work, so a change on disk no longer reloads over them.
- Cmd+G, and a wire dropped on a Subnet, make a working Subnet again.
- The automatic cache no longer returns old pixels after a code edit: a project node is keyed on its compiled bundle, so a change to an imported file (`lib/ripple.ts`), to a helper or constant beside `execute`, or to the body of a server node's `execute` cooks it again. Comment and type edits still hit. Project nodes cook once more after upgrading. `cascade.core.Cache` keys are unchanged.

## 0.28.2 — 2026-12-28

### Removed

- The unused `legacy-dynamic` node registration, from `@field/cascade/runtime`: the types `LegacyNodeRegistration`, `LegacyNodeExecute`, `LegacyNodeFacade` and `LegacyGraphFacade`, and the error `runtime/legacy-adapter-required`. The runtime never ran such a node; it only refused it. `NodeRegistration` stays and is now the same type as `DefinitionNodeRegistration`.
- Inside Studio, five old colour helpers that only their tests used: `hexToRgb`, `rgbToHex`, `isHexColor`, `isRgbColor` and `normalizeColorToRgb` in `src/utils/colorUtils.ts`. They were not part of the package's public entries.

### Changed

- Studio's theme colours are written once, with the dark and light value of each on one line of `src/editor/theme.css`. Every colour is the same as before in both themes.
- `npm run verify` and the pre-push gate stop at once when `dist/contracts`, `dist/runtime` or `dist/kit` is older than its package sources, and name the command to run (`npm run build:cli`). `verify:fast` only warns.
- A push of a runtime file outside the builtins leaves out Studio tests that reach it only through Studio's loop runner and have no loop. When a push needs only picked test files, they run directly, without the walk through every test's imports. Full `verify` still runs every test.
- The slowest package tests and the video tests are split into files that run side by side, and the I/O lane tests overlap.
- Heavy 3D graphs cook about a third faster: the checks on every geometry take a fraction of the time. All of them still run on every geometry, and pictures are identical.
- `cascade run` starts faster: geometry, volume and layout code loads only when the graph needs it.
- Studio is ready to cook images slightly sooner after a cold open: the libvips workers share one download. Files under `/vendor/` stay fresh for ten seconds, so an upgraded package shows up on a reload after that.

### Fixed

- The node icon test loads the icon set first; it could fail on a busy machine.

## 0.28.1 — 2026-12-28

### Fixed

- `cascade check`, and any edit that can move nodes, no longer hang on a very large graph: 0.28.0 compared every pair of wires for the layout score, which took minutes on a graph of 7,800 nodes. A level with more than 4,000 nodes, annotations and wires is now not scored, and `check` says so (`Layout: not scored, too big: the top level`; `data.layout.unscored` with `--json`). Smaller graphs score exactly as before, faster.

## 0.28.0 — 2026-12-27

### Added

- `cascade.geo.Material` sets what faces are made of: roughness, metallic, the colour they give off and, when Set Base Color is on, their base colour, for all primitives or a group. It writes `rough`, `metallic`, `Ce` and `Cd`, and its defaults look as before. It keeps volumes and packed copies; a packed shape's own material wins. It is in the Create menu under Control, and `doc/examples/materials.cascade` shows a matte, a shiny, a metal and a glowing sphere.
- Materials, under a scene's lights on a graphics card: the primitive attributes `rough` (1, matte, when missing), `metallic` and `Ce` (the colour a face gives off), with `Cd` as the base colour. Set them with the Attribute node; Merge, Copy, Transform and packed copies carry them. Geometry with `N` on points or vertices is shaded smooth under lights. A scene with no lights looks as before, and software drawing ignores materials, with the same one warning as for lights. Merge, Unpack, Attribute with a group and Attribute Transfer now give elements without a `rough` 1, not 0.
- Lights shade solid faces in the Render node, Studio's 3D view, the player and web exports, on a graphics card: point, distant, ambient and spot, up to 32, with no shadows yet. `cascade.scene.Light` has a new Exposure. With no light, pictures are as before; with any light, only the scene's lights shine. A light is as strong at any distance. Graphs that already wire a Light into a Scene will look different. Without a graphics card the picture is drawn unlit, with a warning; the 3D view says "lights need the graphics card".
- Studio has the Scene and Light nodes, in the Create menu under Scene. A graph that used either did not open in Studio.
- Render draws shaded scenes on the graphics card where there is one (CLI with Dawn, Studio with WebGPU), much faster, with slightly different edges. Line-only and 2D scenes, hosts with no card and any card failure draw in software as before. Cache keys say which way a picture was drawn. The player and exported web apps draw shaded scenes on the card too; after a failure they use software and ask the card again only after a pause.
- Studio's 3D view draws shaded models on the graphics card, so a model of a million faces turns smoothly where each redraw took a quarter of a second. The picture is the same; edges of lines and dots differ by a few levels. Packed copies of shaded shapes are drawn there too, whole up to 500 million faces in all and a million copies, then as boxes or dots; a card that redraws slowly gets a lower limit by itself. A scene on the card shows up to 10 million items, where software stops at 100,000. Machines or browsers without WebGPU draw as before. `?gpuView=0` turns it off.
- Studio cooks a loop over pieces in the background, so a heavy one no longer freezes the page, and does not run a piece again when nothing about it changed. A loop with a project node, a node that uses the host (files, pictures, a GPU) or a Feedback inside cooks on the page as before; Cook Info says where a loop ran and which node kept it there. `?loopWorker=0` keeps every loop on the page. In a runtime that cooks a graph more than once, unchanged pieces are reused too (`createRuntime({ pieces })`, `run({ showsPiece })`).
- `cascade.geo.CopyToPoints` has Pack and Instance (`pack`): it places one shared shape many times instead of copying it, so a heavy shape on many points stays light. `cascade.geo.Unpack` turns such packed copies into ordinary geometry, the same as copying without it. Transform, Merge, Delete, Group, Attribute, Material, AttributePromote, ForEach, the Loop nodes, Scene and the source of CopyToPoints keep packed copies; every other geometry and scene node except Render refuses them and names `cascade.geo.Unpack`. The Render node, the player and exported editors draw them, the same pixel for pixel as unpacked and with one copy in memory at a time. Without a graphics card, Studio's 3D view draws them whole up to 1.5 million faces in all; above that each copy is its shape's bounding box, above that again, or past 100,000 copies, a dot, and the corner says which and why. When the 3D view cannot draw a geometry, it now says the reason instead of going blank.
- Studio's 3D view names a selected volume, with its size, and says that volumes are not drawn yet; it looked empty.
- `cascade.geo.PointsToVolume` turns points or particles into one solid or cloud: a sphere at every point, sized by Radius and `pscale`, melted together as far as Blend reaches. `cascade.geo.ConvertVolume` turns distances into density and density into distances, and the nodes that work on distances now name it when they refuse a density volume.
- `cascade.geo.VolumeCombine` joins, intersects or subtracts the solids in distance volumes, with a hard edge or a soft join of any width. The two sides may have different voxel sizes and directions.
- `cascade.geo.VolumeReshape` grows, shrinks or hollows out the solids in distance volumes, fills narrow gaps and removes thin parts; the grid grows by itself when a solid needs room. `cascade.geo.VolumeSmooth` softens bumps and hard joins by a radius in world units and keeps the overall size.
- `cascade.geo.Boolean` cuts a finely divided hollow solid in seconds; it took minutes or longer.
- `cascade.geo.MeshToVolume` turns a closed solid into a volume of distances or density, sized by divisions or by voxel size, and `cascade.geo.VolumeToMesh` turns volumes back into closed solids, up to the largest volume, 512 samples a side. Raise its Isovalue to grow a solid with rounded corners, or go below 0 to shrink it. They are in the Create menu under Volumes. A node that cannot work on a volume says so and names `cascade.geo.VolumeToMesh`.
- A guide to loops, `doc/LOOPS.md`, with an example graph that has one loop of each kind, `doc/examples/loops.cascade`.
- Studio's Create menu lists Feedback and Previous. Undo and redo inside a subnet or loop box keep you in it, or in the nearest one still there; the canvas held on to the box of the graph that was replaced.
- When the Viewer shows a node inside a loop, a strip under the picture chooses which piece or step to look at: "Piece 3 of 12", one per loop, outermost first. Drag, type or step; the last one follows the last. The Viewer, Cook Info and the port hover text follow it, and nothing downstream cooks. A loop with a node that is not safe to run just for a look (server, paid, project nodes) shows the choice the next time it runs.
- `cascade.geo.ForEach` runs the nodes inside it once per piece of a geometry (connected parts, an attribute's values or each primitive) and merges the results in piece order; an empty result drops the piece. `cascade.geo.Piece` inside gives the piece, its index and the count. Boxes nest in each other and in Feedback. Studio runs them through the runtime, with the same results. A bypassed For Each passes its geometry on.
- `cascade.geo.Loop`, `cascade.geo.LoopPiece` and `cascade.geo.LoopEnd` run the nodes between them as a loop on the open canvas, without a box. Loop End's mode is Pieces (once per piece, merged, as For Each does) or Feedback (a number of passes, each from the last; `passes` is an input, so a wire can set it). Blocks and boxes nest in each other in any mix, and a Loop Piece always reads its own Loop. A graph where a wire leaves a block without its Loop End is refused, naming the node. Loop End keeps no history of passes; a Feedback box does. Exported editors run blocks too.
- Studio runs a Loop, Loop Piece and Loop End block with the same results as the CLI: it cooks as one unit, its nodes show their last piece or pass, and a failure shows on the node that failed. A block that is half-wired or wired wrong says so on its node, in the CLI's words, while the rest of the graph keeps cooking; finishing the wiring clears it. A bypassed Loop End passes on the geometry its Loop was given, in both.
- Studio draws a quiet area behind the nodes of an open loop, nested loops inside it, once the loop is wired correctly. `@cascade/canvas` takes a `behind` renderer for this.
- Studio says why it refused a wire (out of a For Each, or one that would make a cycle) beside where it was dropped, for a few seconds. It was only in the browser console.
- Studio shows a wire that joins mismatched types as a quiet line on the node itself, a faint tint in muted text, not the red of an error. Cook Info still says the same.
- A text note's panel in Studio shows its content and colour rows again: the Inspector compared annotation types in lower case, but they are `Text`, `Line` and `Polyline`, so the panel stayed empty and editing a note's text or a line's length did nothing.
- A note's new colour, text or size shows on the canvas at once, and the colour picker stays open while a colour changes, for notes and nodes. It used to go back to the old colour.
- Pressing a node no longer leaves an undo step when it does not move, so Undo after adding a For Each and stepping into it removes the box and returns to where it was, and a click keeps the redo stack.
- CLI and MCP: adding a For Each also adds its Piece and Output, wired, a Feedback its Previous and Output, and adding a Loop also adds its Loop Piece and Loop End. Studio adds the same nodes, in one undo step. Wires and moves go straight into For Each and Feedback instead of inventing `input_N` ports, and a wire out of a For Each is refused with the way to do it, in Studio too. Studio keeps a For Each's contents nested on load and save. Exported editors run both loops.
- `run({ onLoopPass })` calls the host after each pass of a loop, while the nodes inside still hold that piece's or step's outputs. It cannot change or fail the run.
- When a node inside a For Each or Feedback fails, the run's `runtime/execution-failed` diagnostic carries that node's id as `path`, so a host can mark the node.
- A `RuntimeHost` can give one node its own capabilities with `nodeCapabilities({ id, moduleId })`, for libraries that each bring their own assets. Without it every node takes `capabilities`, as before.
- A GPU texture made inside a loop box in Studio stays valid after the cook. A For Each keeps every piece's texture until it has published them; early ones could be recycled for later pieces.
- `createRuntime({ textures })` takes a texture store from the host, so a texture a run returned can outlive that graph. `TextureStore` is exported for it. Without it each graph still frees its textures when it is disposed.
- `cascade.geo.Bend` bends geometry along an arc towards any side, keeping its length. It fits itself to the geometry, or works on a region set by hand: what lies past the end moves along with it, and the other side can bend too. `cascade.geo.Twist` turns geometry about an axis and `cascade.geo.Taper` narrows or widens it, over the same kind of region. All three drop `N`. `cascade.geo.Ray` projects points onto another geometry, along their normals, one direction or to the closest place, and can write the distance, the surface's normal and a group of the points that hit; a point that misses stays.
- `cascade.geo.Reduce` lowers the number of polygons while keeping the shape, to a percentage or a triangle count, and can hold open edges and seams. `cascade.geo.Remesh` rebuilds a surface from even triangles of about one edge length, keeping creases, open edges and seams. A closed solid stays closed with both.
- `cascade.geo.ModelFile` opens a 3D model from the project: STL (binary or text), OBJ or GLB, told apart by content. The result is a solid like any other: shared points welded, faces outwards, hollows kept, ready for a boolean. OBJ and GLB bring `N`, `uv` and `Cd` per corner and `name` and `material` per face. A GLB that points at other files, or needs Draco or meshopt, is refused. Browser exports now include the file a `file: true` prop names, for image File too.
- `cascade.geo.Sweep` runs a cross section, a round tube or a ribbon along curves, with roll, twist, `pscale` sizes, corners that keep their thickness and capped ends, so a closed section makes a solid. A closed curve joins without a jump, and attributes come from both the curve and the section. `cascade.geo.Subdivide` rounds a mesh by Catmull-Clark, with creases that stay sharp for a set number of steps, or only adds points with Bilinear; borders and polylines smooth along themselves, and a solid stays solid. `cascade.geo.Scatter` places points over a surface by count or density, evenly spaced or at random, with the normal and attributes of the place each landed on; more points leave the earlier ones where they were. `cascade.geo.Mountain` displaces points by layered noise along their normals, one direction or every axis. All but Scatter drop `N`.
- `cascade.geo.PolyExtrude` pushes polygons out along their normals, each on its own or connected ones as one piece, with an inset, divisions and groups for front, back and sides; a closed 2D outline becomes a solid. `cascade.geo.Revolve` turns an outline about any axis, all the way round or along an arc, and caps it into a solid. `cascade.geo.Mirror` reflects geometry in a plane and joins the seam, clipping first if asked. `cascade.geo.Clip` cuts with a plane, keeps one side or both, and with `fill` closes the cut, holes included, so a boolean still takes it. Attributes and groups survive; PolyExtrude and Revolve drop `N`. Curves are refused where they would have to be cut or extruded: resample them first.
- `cascade node caption <graph> <node>... --side right` (MCP `node_caption`, `cascade edit` op `node.caption`) draws a node's comment right of its output dots, so a wire going down no longer runs through it; `below` is the default. Saved as `captionSide` on the node, drawn by Studio, and measured there by the layout score.
- `cascade graph layout <graph> [--in <subnet>] [--pin <id>]...` (MCP `graph_layout`, `cascade edit` op `layout`) re-lays a graph so it reads cleanly, positions and frame sizes only. `cascade check` prints the layout score and returns it as `data.layout` with `--json`; it never fails the check. An edit that raises the score's cost by 4 or more is saved with a warning that names what got worse.
- `scoreLayout` in the runtime counts what makes a graph hard to read: crossed wires, wires behind a node or over another node's caption, overlaps, wires running up, and nodes just off a row or column. `layoutDocument` re-lays a graph or one subnet and moves a level only when it scores better; pinned elements and hand-made rows stay.
- `cascade.geo.Fuse` merges points within a distance of each other. `cascade.geo.Clean` removes unused points, repeated corners and polygons with no area. `cascade.geo.FillHoles` closes each hole in a surface with one polygon, up to `maxSides`. `cascade.geo.Connectivity` numbers connected pieces, by shared points or shared edges. `cascade.geo.Measure` writes `area`, `perimeter` and `volume` attributes. Attributes and groups survive all five.
- `cascade.geo.Attribute` creates or changes an attribute on points, vertices, primitives or detail, from a value, noise or an expression per element (`@P.y * 2`, `[@P.x, 0, 1]`), set, added or multiplied, on all or a group. `cascade.geo.AttributePromote` moves attributes between classes by average, median, mode, minimum, maximum, sum, first or last. `cascade.geo.AttributeTransfer` copies them from the nearest points or primitives of another geometry, with a distance, a blend width and several samples. `cascade.geo.Resample` rebuilds lines and Bezier curves as evenly spaced polylines, by length or segments, whole or edge by edge so that corners stay. `resampleGeometry` used to refuse a Bezier; it now follows the curve.
- `cascade.geo.Group` names a set of points or primitives by Houdini-style pattern (`leaf*`, `0-9`, `@name=leaf*`, `@P.y>0`), bounding box or direction, and replaces, joins, intersects or subtracts from a group of the same name. `cascade.geo.Delete` removes a group, or everything but it (`deleteNonSelected`). A primitive that uses a deleted point goes whole, points left unused go too unless `keepPoints` is on, and every other attribute and group survives.
- `cascade annotation add|set|rm` draws text, sticky notes and frames in a graph, with colour and size; a frame takes `--around <node>,<node>` and is fitted to them. `cascade node color` tints nodes. The same operations are MCP tools and `cascade edit` ops (`annotation.add`, `annotation.set`, `annotation.remove`, `node.color`), and `cascade graph read` returns annotations and colours. Studio draws a frame in its colour.
- A node definition can declare a `shape`: `box` (the default), `pill`, `dome`, `cup` or `leaf`. Studio draws it for project and built-in nodes; ports, tint, selection and cook state follow it.
- Node icons `Bell`, `Database`, `File`, `Heart`, `Restart` and `Question`. Icons only nodes use now load on demand, which takes about 6 KB off first paint.
- The colour ramp editor loads the first time a ramp is shown, which takes about 7 KB off first paint.

### Fixed

- A line with one end behind the camera is cut there and the rest drawn, in Studio's 3D view, `cascade.geo.Render`, the player and exports. It was left out whole, so grid lines went missing close by or low over the grid.
- An exported editor no longer keeps saying "Exporting…" after an export has failed, and an output that cannot be drawn shows its message on its own card under Inspect stages while the others still show.
- Opening and saving a graph in Studio keeps the contents of a `cascade.core.Feedback` node inside it. They were moved to the top level on load and saved there, which broke the loop. Studio can now step into the node to show them.
- Studio runs the contents of a `cascade.core.Feedback` node, with the same results as the CLI on the same graph, nested loops and subnets included. An edit inside the box, or to a value wired into it, cooks the box again. A bypassed node inside passes its input through, a failure shows on the node that failed, and the time limit applies to each node inside, not to the whole loop.
- Three faults with a `cascade.core.Feedback` loop: cooking a node inside it now runs the loop instead of doing nothing, a node inside it that feeds nothing no longer fails the run when the loop is the target, and a Cache node inside it passes its value through and reports `off` instead of failing.
- A cancel or a timer now lands during a long `cascade.core.Feedback` loop of synchronous nodes. It waited for every step before.
- Copy and paste in Studio keeps a node's colour. It was dropped on copy.
- A loop cook that was superseded after its run ended kept the pictures it had pinned for the Viewer, so they were never released. It gives them back now.

## 0.27.0 — 2026-12-25

### Changed

- The value type `mesh` is retired; no built-in node used it, and solids are `geometry`. The subnet Input and Output nodes no longer offer it, and its preview and the `Mesh` interface are gone. A project node or saved graph that declares `mesh` still loads and passes values through, with a `node/deprecated-type` warning.
- `cascade help node` (and MCP `node_help`) hides a node by its declared `category: 'project'` alone. Core no longer hides the `ntl-*`, `nc-*` and `vikos-*` families by name; a project node that should stay out of the default list declares the `project` category. The placement guidance in AGENTS.md and doc/PROJECT_AUTHORING.md ("Where a node goes: project, commons, core") gains the search order, the full commons bar and core's lean rule.
- Core names no private project. The kit's moment-record and photo-moment module is removed (`@field/cascade-kit` loses that entry point; its one consumer keeps a local copy). The export leak scanner's project-specific endpoint rule is replaced by cascade.json `"privatePatterns"`: regular expressions, matched case-insensitively, that a project declares for its own private hosts and API paths; a match stops the export like any other leak. Comments, tests and docs are reworded to match. The phone-HEIC decode test now runs only when `CASCADE_TEST_PHONE_HEIC` names a file.

### Added

- Solid models: `cascade.geo.Box`, `Sphere`, `Tube` (a cone when one radius is zero), `Torus`, `Grid`, `Normal` and `MeshCheck`. A solid is closed polygon faces over a 3-wide `P`, wound outwards with shared points. `MeshCheck` reports closed or open, winding, edges shared by more than two faces, volume, area, bounds and parts, with the place of each problem, and can stop the run. Tube's End Caps are on by default, unlike Houdini's.
- `cascade.geo.Transform` works in 3D: `translate`, `rotate`, `scale` and `pivot` take three numbers, with `uniformScale` and `rotateOrder`. In 3D it turns `N`, `v`, `up` and `orient` with the points and rewinds mirrored faces. 2D geometry stays 2D unless the transform leaves the plane. Graphs that send two numbers, or one for `rotate`, cook as before, on 3D points too: z, `N` and the winding are then left alone. One exception: an `any` wire carrying three numbers used to lose the third, which now counts as z.
- A `vec3` input can declare `alsoAccepts: ["vec2", "float"]` to take those types as wires and saved values. `widenToVec3` in contracts makes three numbers of them.
- `cascade.geo.CopyToPoints` places a 3D source in space, by Houdini's point attributes in its order: `pivot`, then `transform` alone, or `pscale` times `scale` and `orient`, else `N` (else `v`) with `up`, then `rot`, then `P` plus `trans`. Quaternions are x, y, z, w. A 3D source used to be moved in x and y only and turned about z; it now follows z, and its +Z, not its +X, points along `N`. The target attributes that place a copy are not carried onto it. 2D sources copy as before.
- `cascade.geo.Render`, Studio's viewport and exported players shade solid faces: closed polygons over a 3-wide `P` that share an edge with another face, flat lit by one light fixed to the camera, with a depth buffer that also hides the lines and points behind them. The colour is `Cd`, else the new `fill` prop. 2D output is unchanged. Studio loads the shader at the first draw of a 3D geometry.
- `cascade.geo.Boolean`: union, intersect and subtract for closed solids. Input B may hold many cutters, overlapping or hollow, cut in one batch. Open and inside-out inputs are refused with what is wrong and where. Attributes and groups come from the source faces, the faces B leaves are in the group `cut` (`cutGroup`), and flush solids that carry the same join into one clean face. The kernel loads only when a Boolean cooks. `cascade build` and `cascade export` ship it (`manifold.js`, `manifold.wasm`) only for a graph with a Boolean, and that export's `vercel.json` allows WebAssembly; a host with its own content policy needs `'wasm-unsafe-eval'`.

- Projects import nodes from read-only node sources. `cascade.json` `"nodes": { "from": ["../commons"] }` names folders (relative, as for `reads`) whose `nodes/` are searched after the project's own, so a local node of the same name wins. A graph names an imported node `project.<name>` like a local one, so moving a node between a project and commons changes no graph. A source's own `nodes.from` is followed (direct sources first; each folder once, which also stops cycles). Imported nodes cook in `cascade run`, the Studio compile and both export builds, with their `../../lib/` imports resolving inside the source; Studio watches them. Writes are refused (`project.X is imported read-only from ../commons; …`), and `cascade help node` marks them `(imported from <source>, read-only)` with a `from` field in `--json`. doc/PROJECT_AUTHORING.md, "Where a node lives".

### Fixed

- `cascade share <folder>` accepts an exported editor that has a Boolean. The leak scan stopped it because the solid kernel names `file://` itself; a top-level `manifold.js` with exactly the installed kernel's bytes is now skipped, and every other file is scanned as before.
- An exported Studio (`cascade export --studio`) drew the 113 Spring butterfly sheet on black where `cascade run` gave white paper. Loading a graph turned a hex string on any prop into a colour object before a project module's definition had arrived, so pen-paper's `paper: '#ffffff'` (declared `type: 'string'`) reached `fillStyle` as `{r,g,b}`, which the canvas refused. A hex string is now coerced only on a prop already declared a colour, or when a dynamic node declares it one; checked in Chrome against the CLI cook (no pixel off by more than 5/255).
- Re-exporting into a parent folder no longer deletes a nested export or any file the export did not write. Both exporters now replace only the entries an export writes (`index.html`, `editor.js`, `assets`, `vendor`, `gallery`, manifests and the rest of the new build), and stop with an error, deleting nothing, if another export sits inside one of those entries.
- MCP `set` reads a value as `cascade set` does: a string is read by the declared type (`"0.5"` sets a float, quoted text is unquoted), and a JSON array or object on a `string` parameter is stored as its JSON text instead of `"[object Object],[object Object]"`.

## 0.26.7 — 2026-12-21

### Added

- Studio lists graphs in subfolders. `listGraphFiles` walks a project to depth 6 (skipping dot-folders, `node_modules` and symlinks), so `?graph=derivatives/<id>/graphs/<name>.cascade` opens that graph instead of Untitled. Top-level graphs sort first, and the default graph is still chosen from the top level only.

### Fixed

- Studio's auto-commit ignores a git hook's `GIT_DIR` and the other repo-locating `GIT_*` variables, so a push gate can no longer commit a test project's changes into the repository being pushed.
- The release checks (`check-pack`, `smoke-package`) read `npm pack --json` whether npm prints an array (npm 10) or an object keyed by package name (npm 12), so the publish workflow's `npm@latest` no longer stops the build.

### Changed

- The frozen Studio answers load on first use, taking first-paint JS from 990,661 to 989,289 bytes.

## 0.26.6 — 2026-12-17

### Added

- Brand derivatives. A folder with `derivative.json` (id, name, `parent`, `parentGraph`, `studioMode`, `graph`, `libs`) inside a project is a fork of a project graph with its own `nodes/`, which is searched before the project's (a pin resolves to the first layer that has that version). `cascade <derivative folder>` opens its graph in the project above it; in Studio, `?derivative=<id>` opens a derivative as its own variation with its parent linked, and `GET /api/derivatives` lists them. doc/PROJECT_AUTHORING.md, "Brand derivatives".
- Library pins. `lib/<name>@N/` imports resolve to the frozen folder, or to `lib/<name>/` when its `lib.json` declares version N; a derivative's `libs` pins its nodes' unpinned `lib/<name>/` imports. Applied in the Studio compile, `cascade run` and both export builds.
- Derivative mode reaches exports, node writes and `cascade open`. An export of a graph inside a derivative records it (`derivative`: id, name, `studioMode`, `parent`, `parentGraph`) in `export-manifest.json` and, for `--studio`, in `frozen-studio.json`, where the frozen page shows its mode badge; the plan prints a `Derivative` line. `PUT /api/nodes/<module>/<file>` and `POST /api/nodes` take `?derivative=<id>`: an existing module saves to the folder it resolves to (the file a read returned), a new one is created in the derivative's `nodes/`, never the parent's; the Studio code editor sends it. `cascade open` on a graph inside a derivative adds `derivative=<id>` to the URL. doc/PROJECT_AUTHORING.md, "Brand derivatives".

### Changed

- A graph's project root is the nearest folder at or above it holding `cascade.json` (the graph's own folder when there is none), for `run`, `check`, `look`, `sweep`, `lock`, `ladder`, `open`, `share` and exports. A graph in a project subfolder now loads the project's `nodes/`, libraries and cache. `cascade render` still writes `renders/` beside the graph.
- Saving a symlinked graph writes through the link (CLI and Studio) instead of replacing it with a copy.
- A smaller npm package. The Monaco code editor is its own package, `@field/cascade-code-editor` (TypeScript language only), which Studio loads from `/vendor/code-editor/` when it is installed; without it code panels are a plain text area. Install it with `npm install -g @field/cascade-code-editor` (or in the project).
- `wasm-vips` is an optional peer dependency instead of a bundled one. Studio serves it from `/vendor/wasm-vips/` when installed (project, beside the Cascade install, or global) and `export --studio` copies it in; without it the image kernels fall back to the JS kernels and the console prints the install command, `npm install wasm-vips@0.0.19`.
- Studio compresses at serve time instead of shipping a `.br` and `.gz` beside every built file. Brotli and gzip are made in the background after the server binds and cached on disk by content in `CASCADE_COMPRESS_CACHE` or `~/.cache/cascade/compressed` (`off` disables); a file not cached yet is served uncompressed.
- The Studio derivative badge and the wasm-vips loader load lazily, keeping first paint under its bundle budget.

### Fixed

- An export of a derivative graph looked for project modules only in the project's `nodes/`, so a node the derivative owns failed as "no project module found"; it now searches the derivative's `nodes/` first, as `run` and Studio do.
- Studio's node watcher covers each derivative's `nodes/`, so a save in derivative mode reloads the module like any other.
- The installed CLI works again. The published 0.26.4 shipped `dist/cli` importing the unpublished workspace package `@cascade/runtime/node-versions`, so every `cascade` command failed with ERR_MODULE_NOT_FOUND after a fresh `npm install`. The CLI build now bundles every `@cascade/*` workspace import (resolved through each package's `exports`, and a build error when one has no source), and `scripts/check-pack.mjs` (in `prepack` and `npm run verify`) fails a tarball with any import that is not a builtin, the package itself or a declared dependency; under `prepack` and `npm run check:pack` it also installs the tarball offline and runs `cascade --version` and `cascade check`.

## 0.26.5 — 2026-12-17

### Added

- Gallery preset tiers. A preset in `editor.presets` can be declared core with `pinned: true`, `tier: "core"` or `status: "core"` (the field `looks/pulse/*.json` uses in commons). Gallery mode (`?mode=gallery`) draws core presets first as large tiles, in declared order, then the rest in a smaller grid labelled Experiments, keeping their `appliesPresets` groups. Graphs without the field load, save and draw unchanged. doc/EDITOR_EXPORT.md, "Gallery".

## 0.26.4 — 2026-12-17

### Added

- `cascade.core.Thread`: one line of work on a canvas. In (`in`, variadic) is what the thread is given; Out (`out`) is what it produced, recorded in the `out` prop by whoever does the work and passed on as a list, so one thread's Out wires into the next one's In. `thread` names the thread (in Cairn, the agent's thread id), `title` is what a canvas shows, and `given` passes In on as a list. doc/NODE_REFERENCE.md.
- `@cascade/canvas` (packages/canvas) takes node bodies by type (`renderers.nodes`, any type not listed draws as before), theme tokens (`theme.tokens`, theme.css names set on the canvas root), a `readOnly` canvas (pan, zoom, select and copy; no drags, wiring, deletes, pastes or tool drawing) and `mountCanvas(el, { host, graph, renderers, theme, readOnly })` returning `fitView`, `focus`, `setTheme` and `destroy`, for hosts that are not Svelte apps. Studio passes none of these and draws as before.

## 0.26.3 — 2026-12-17

### Added

- Node version pins. A definition takes `version` (a positive integer, 1 when left out), and a graph can name `project.<name>@<N>`: `nodes/<name>@<N>/` (a frozen copy) when it exists, else `nodes/<name>/` when that is version N. A missing version fails `check`, `run`, export and the Studio load with `node/missing-version`, listing the versions there are; a frozen copy declaring another version is `node/version-mismatch`. A bare name is the current version, so graphs without pins load and save unchanged. For brand derivatives that keep `pulse-volume@N` while the core moves on. doc/PROJECT_AUTHORING.md, "Version a node and pin it".
- `cascade.core.Thread`: one line of work on a canvas. In (`in`, variadic) is what the thread is given; Out (`out`) is what it produced, recorded in the `out` prop by whoever does the work and passed on as a list, so one thread's Out wires into the next one's In. `thread` names the thread (in Cairn, the agent's thread id), `title` is what a canvas shows, and `given` passes In on as a list. doc/NODE_REFERENCE.md.
- `@cascade/canvas` (packages/canvas) takes node bodies by type (`renderers.nodes`, any type not listed draws as before), theme tokens (`theme.tokens`, theme.css names set on the canvas root), a `readOnly` canvas (pan, zoom, select and copy; no drags, wiring, deletes, pastes or tool drawing) and `mountCanvas(el, { host, graph, renderers, theme, readOnly })` returning `fitView`, `focus`, `setTheme` and `destroy`, for hosts that are not Svelte apps. Studio passes none of these and draws as before.

## 0.26.2 — 2026-12-17

### Added

- Line annotations carry an optional Link: `from` and `to` (node or annotation ids), a `label` drawn at the line's middle, and a `mark` of `open` (the default, left out of the file), `picked` (accent colour, heavier) or `dropped` (dashed, faded, label struck through). A linked end follows its element's edge as it moves; an unlinked end, or one naming an element not on this level, keeps the drawn position. Pasting re-points a link at the copied element. Graphs without Links load and save unchanged. The saved shape is `CascadeDocumentLink` in `packages/contracts/src/link.ts`.

## 0.26.1 — 2026-12-16

### Changed

- A Studio | Editor switch at the top right of the menu bar, the current mode filled, in the same place in both modes: one click either way. It replaces Editor mode's "Open Studio" button. A frozen export shows it only when its Studio answers, and "Studio" hands the session over; in a Studio opened from an export, "Editor" hands the session back to that export. The View menu entries stay.
- The node graph is bolder: node names 12px semibold, comments larger and darker, wires 2px and darker (2.75px in focus), node outlines a clear mid-grey, in both themes. Selected, faded and stale (not yet cooked since a change, deliberately dimmed) nodes stay distinct; the stale level is now `--graph-node-opacity-stale` in `theme.css`.

### Fixed

- `cascade export` and `cascade export --studio` keep `editor.buttons` and `editor.links`; 0.26.0 dropped both, so an exported editor had no scripted buttons or linked controls.

## 0.26.0 — 2026-12-16

### Added

- Gallery mode: `?mode=gallery` shows the graph's presets as a grid of pictures over Editor mode; tapping one applies it and opens Editor mode. `cascade export --studio` is no longer frozen to Editor mode: `?mode=gallery|editor|studio` picks the mode, `--mode` sets what the page opens on, and `--mode gallery` bakes a picture of each preset into `gallery/`. `--base` works as before. doc/EDITOR_EXPORT.md.
- The Viewer has Fill and Original for a node with `width` and `height` props and a camera in its own props. Fill cooks the same camera at the panel's shape as overscan (wider adds width; taller divides `zoom` or widens an orbit `fov`, as camera props frame the picture height) and draws the output frame, or the Gate inside it, with the outside dimmed; it cooks at the panel's pixels up to the frame's own density, half while moving. Original is the frame as it renders. Fill is the default in Editor mode, Original in Studio. The size is a cook substitute, so saves, renders and exports stay at `width` x `height`; the Timeline's frame cache clears when the cook size changes. doc/VIEWPORT_HOOK.md, "Fill".
- Editor sections declare `buttons` (rows that set, reset, randomise, step or copy published parameters) and `links` (one parameter drives others: mirror, offset, scale or a small expression). A target outside the editor's own published parameters, a bad expression or a cycle of links is a declaration error. Studio's Editor panel (and `--studio` exports) and the plain exported page draw the buttons and apply the links; in Studio a press, with what its links write, is one undo step, and the Build panel places buttons like any row. `reset` returns to the values the graph was loaded with. doc/EDITOR_EXPORT.md.
- `cascade export --studio --base /volumes/` writes the frozen Studio for a subpath of its host: page, lazy chunks, workers and fonts all load from under the base. doc/EDITOR_EXPORT.md.
- The Editor panel has a Build panel toggle (off by default). Drag rows onto headings, tabs, X/Y/Z lines and folder switches, or use the keyboard menu, and the panel writes the same `editor` keys by hand-editing would: one undo step per drop, other fields kept. No new contract keys. doc/EDITOR_EXPORT.md.

## 0.25.0 — 2026-12-16

### Added

- `texture` ports work between portable nodes that declare `gpu`: the wire carries a live GPU texture at full precision (`outputTexture` in `cascade/gpu`), only what follows an edit cooks again, and bypass passes the input texture on. doc/PROJECT_AUTHORING.md, "Texture wires".
- The Viewer draws a node's `texture` output, with channel, layer and range (Auto or 0 to 1) in its bar and the stored values under the pointer.
- A viewport hook reads the nodes upstream (`inputs`), and its handles, objects, rig and refine can name another node to write to. One drag over several nodes is one undo. doc/VIEWPORT_HOOK.md.
- The Editor panel takes four optional layout keys: `editor.tabs` (a tab bar; a parameter's `tab`, else its folder's), `editor.folders` (a header on/off switch bound to a parameter, one undo step per flip, other rows greyed while off), `row` (number parameters sharing a name draw as one X/Y/Z line) and `disabledWhen` (a row stays in view, greyed and not editable). Graphs that use none draw as before. doc/EDITOR_EXPORT.md, "Rows: conditions, groups and inheritance".

### Changed

- Studio and Editor mode draw a GPU node's picture straight from its texture. It is read back only when something asks for the pixels, so a drag over Pulse Volume shows about 60 pictures a second.
- The Editor panel shows one-line rows, and picking an object shows only that object's rows, with Scene to go back. Objects and fixed list entries take `visibleWhen`. doc/EDITOR_LISTS.md.
- Project nodes compile `cascade/gpu` from the running Cascade, as they already did `cascade/image` and the other helpers, whatever copy the project has installed.

### Fixed

- A graph of many project nodes opens fully wired. Studio stopped its load cook while modules were still compiling, so most nodes came up with no inputs and the viewer stayed empty.
- Bypass works in Studio on every definition node: it passes the input of the same name and type on, and an output with none is empty. It used to run the node anyway, and the B key switched it on and off again in one press.

## 0.24.0 — 2026-12-02

### Added

- The sketch kit ships inside the package: import `@field/cascade/kit/<module>`; Cascade Commons installs from npm alone.
- `cascade run --out` on a single frame, and `cascade render`, write `live.png` and `live.json` beside the frames during the cook, refreshed every 3 s from node events, so a long render can be watched.

- `cascade.core.Look`: a table of named looks (a JSON array of objects, one per look) and the look at `index`, as a bundle. A fractional index crossfades between neighbours: numbers and number lists mix linearly, fields named in `circular` (`*Hue` matches a suffix) mix the short way round the colour wheel, text switches at the half. Outputs `bundle`, `name`, `index`, `count`. One node can then stand where six copies carried the same 47 props: declare a `bundle` input (say `look`) on it, wire the Look in, and give each prop the expression `ch("look.hour")`. Key or drive `index` (`$F - 1`) to step or crossfade.
- Export Batch takes a `label` input and a `{label}` name token (the label, else `{name}`). Recipe for N named stills from one graph: Look `index` = `$F - 1`, Look `name` into Export Batch `label`, pattern `sky-{label}`, then `cascade run <graph> --frames 1-N`.

### Changed

- `cascade run --frames` no longer stops with "No image output to save" on a graph that has an Export Batch and no `--node`: the Export Batch writes the files, so a frame with no other image port is a finished frame.
- The website has a "Made with Cascade" section and links to [cascade-commons](https://github.com/marcuswendt/cascade-commons).

### Fixed

- The node cache store copies a value before the behind-write: a trusted value mutated by the next node no longer corrupts the cached entry.
- Video Frames cuts a time that is asked for twice once (it seeked twice).

## 0.23.0 — 2026-11-28

Requires Node 26 or newer (`engines.node` was 22).

### Added

- Nodes inside a subnet are now cached across runs like any other node (they never were). A subnet-heavy graph (cloud-type) re-runs in 0.4 s instead of 3.1 s with identical pixels, and nodes that cannot be cached no longer pay for a cache key. `cascade run --json` and the trace list only the nodes that cooked on a cache hit (`skipHitCones`). doc/PROJECT_AUTHORING.md.

- `cascade run --json` returns `data.outputs`: `{ node: { port: value } }` as plain JSON, so an agent reads a Measure, a Diff or a report from the run's answer. Buffers are `{ "$bytes": n }` / `{ "$array", length }`, oversized values `{ "$truncated": true }`.
- Preflight in `cascade check` and at the start of `cascade run`: a missing or outside-project file, a missing key, WebGL2 in a headless run and a stale Python environment stop the graph in milliseconds, naming the node (an absolute path that exists, and a value outside `min`/`max`, are warnings). Node definitions declare it with `file: true` on a string prop, `requires: ['webgl2']` and `keys: ['A|B']`.
- `run`, `validate`, `check` and `inspect` refuse an unknown flag and name the nearest one (a misspelt `--no-cache` was ignored before).
- A graph node that names a type that does not exist, and a project node that imports a package the project has not installed, now get a "did you mean" and an `npm install` message instead of a cache-file path.

### Changed

- Headless runs read absolute file paths as they are (the leading slash was stripped, giving `<project>/Users/...` and a doubled-path ENOENT). Writes stay in the cache folder.
- Documented that `--no-cache` (MCP `noCache`) skips only `<graph>.cache`; the `.cascade-cache` stage store stays on, and there is no `--cold`.

## 0.22.0 — 2026-11-28

### Added

- `cascade studio` can serve https, so remote Studio (LAN or tailnet) is a secure context and runs wasm-vips instead of the JS kernels: `--https`, `--tls-cert <file>`, `--tls-key <file>` (or `CASCADE_STUDIO_HTTPS`, `CASCADE_STUDIO_TLS_CERT`, `CASCADE_STUDIO_TLS_KEY`), also on `cascade serve start|restart|install`. You supply the certificate (`tailscale cert <name>.<tailnet>.ts.net` writes one); a half-specified pair is an error, not a silent http fallback. COOP, COEP and CORP are unchanged and sent over https too, and plain http stays the default and stays on the JS kernels. doc/CLI_REFERENCE.md, "Studio's fast kernels".
- `cascade run --gpu-runs` (also `CASCADE_GPU_RUNS=1`, and `gpuRuns` on the MCP `cook` and `render` tools) cooks a chain of consecutive Levels, Invert, Curves, Blur and Composite nodes as one run on the Dawn device: one upload of the head and of each Composite layer, one readback. Opt-in; libvips stays the default and the fallback, and a step the GPU cannot take (another layer size, a base with transparency for Blur and Composite, no Dawn or adapter) cooks on libvips with a warning that names the node and the reason. Nodes named by `--node` and `--out-node` are never fused away. Levels, Invert and Curves are byte-exact against libvips; Blur and Composite are within 2 per byte. A 4K ten-node chain takes 31 ms against 152 ms on libvips, with 1 readback and 3 uploads. doc/HEADLESS_GPU.md, "GPU runs".

## 0.21.0 — 2026-11-28

### Added

- Node GPU code can now upload pixels to a texture (`uploadPixels` in `server/src/runtime/gpu`), the mirror of `readTexture`. Round trips are byte-identical up to 4K. Measured on Metal: a ten-node 4K chain on the GPU is 15–43 ms against 81 ms on libvips; doc/HEADLESS_GPU.md has the numbers and a known Dawn crash (do not block the main thread while a device is in use).
- `cascade.gen.Model` has a `mockLatencyMs` prop (mock provider only, default 0) so model-call overlap can be tested without a network. Eight 300 ms mock calls through `cascade run` take 2.49 s on 1 I/O lane, 0.68 s on 4 and 0.37 s on 8. Tests now cover this end to end, plus the video `preview` preset's software fallback when VideoToolbox fails. Studio runs wasm-vips (isolated) in Chromium, Safari's WebKit and Firefox.

### Changed (speed)

- Noise is about 9 times faster headless with the same pixels: the loop itself is 1.9 times faster, and it now runs on worker threads, split into row bands (one 8 MP node 1.3 s to 0.15 s; the review's 8-branch Noise, Blur, Vignette graph 17.8 s to 4.0 s). `CASCADE_KERNEL_WORKERS` sets the workers (0 keeps it on the main thread); `CASCADE_CPU_LANES=1` does too. The worker mechanism is general (`runBandKernel`, see doc/PROJECT_AUTHORING.md, "Band kernels"); other pure pixel nodes can opt in. Studio runs Noise on the main thread as before, with the faster loop.

### Fixed

- A saved output taken from the cache is now the same file as a computed one (it was a 14 MB PNG against 3.5 MB for the same pixels). The final PNG is kept beside the cache entry, so a hit copies it (about 0.1 s for eight 8 MP outputs) instead of encoding again. `--out` and frame-sequence saves write independent outputs in parallel (eight 8 MP outputs: 4.3 s to 1.1 s). `--no-cache` skips `<graph>.cache` as before; the help and docs now say `.cascade-cache/` (working images, paid media) is a separate folder that is still written.

### Changed

- Less overhead around each node in `cascade run`: big images (over 4 MiB) are hashed in parallel on the thread pool, cache entries start writing as each node finishes and finish while the last PNG saves, Levels and Curves make one pass over the pixels, and the thread pool is 4 to 8 threads (set `UV_THREADPOOL_SIZE` to override). The automatic cache now keeps nodes that took 10 ms or more (was 25), so a chain of fast nodes no longer re-cooks on the second run. A ten-node 8 MP chain: 2092 to 1864 ms cold and 307 to 79 ms cached (whole process, loaded machine); pixels are identical. Big images get new intermediate file names, so old ones in `.cascade-cache/` are not reused once.
- `cascade run` and `cascade render` cook independent nodes at the same time without a warm Python worker: up to `min(8, cpus - 1)` at once, `CASCADE_CPU_LANES` to change it (1 is the old one-at-a-time run). Eight 8 MP libvips branches cook about 27% faster; a graph of pure-JS nodes such as Noise gains nothing, as those hold the main thread. Python stage calls and `ioBound` nodes keep their own limits. Saved outputs are now the same bytes whichever order nodes finish in (an evicted intermediate used to be copied as a larger level-1 PNG). In the run trace, node times are each node's own wall time, so with overlap they add up to more than `ms`.
- Studio now cooks on wasm-vips: the server sends COOP/COEP (and CORP for embeds) on every response, so the page is cross-origin isolated. 8 MP six-node cold settle 7.9 s to 2.7 s; a Blur edit 11.8 s to 0.2 s. Plain http on a LAN stays on the JS kernels; the console says which kernels run. `CASCADE_STUDIO_ISOLATION=off` opts out (doc/CLI_REFERENCE.md)
- The build writes brotli and gzip copies of Studio's wasm, JS and CSS and the server serves them: the vips wasm is 1.6 MB on the wire instead of 5.2 MB

## 0.20.1 — 2026-11-28

### Fixed

- Studio: an image cook no longer hangs with an empty Viewer. In 0.20.0 `wasm-vips` loaded on a page that is not cross-origin isolated (Studio sends no COOP/COEP headers), its first call never settled and the JS fallback never ran. It now refuses to load there, so the JS kernels answer. On an isolated page each libvips image is freed once (0.20.0 freed some twice and every resample threw).

### Added

- `ioBound?: boolean` on node definitions (and in the definition schema and validator): the cook waits on the network, not the CPU. A headless run counts such nodes against a separate lane limit (default 8, `CASCADE_IO_LANES` overrides) instead of the CPU lanes, so independent hosted-model calls overlap even with one CPU lane, and the Python stage pool widens to `max(stageWorkerCount, ioLanes)` while they run. Nodes still start in graph order; run trace order and cache keys are unchanged. `cascade.gen.Model` is `ioBound`. New runtime options `ioLanes` and `onIoActive`; see doc/PROJECT_AUTHORING.md.

## 0.20.0 — 2026-11-28

Round 4: performance and shape. Measured against 0.19.0 on one machine (medians of 3): a ten-node 8 MP chain 8.2 s to 2.0 s cold and 0.29 s on an identical rerun, a six-variant sweep 38 s to 2.8 s, a Gaussian blur at 8 MP 10 s to 9 ms, JPEG export at 8 MP 1.1 s to 70 ms, a video chain 3.0 s to 1.3 s, cold start 330 ms to 88 ms.

### Changed: pixels differ

- Resize, Composite, Transform, Blur and Feather run on libvips (`sharp` headless, `wasm-vips` in Studio), behind a `PixelKernels` interface; the JS kernels stay as the fallback and the golden reference. **Output is not byte-identical to 0.19.0**: a Blur differs by about 1 level on average (max about 6), a ten-node chain by a mean of about 6.9 per channel. Border pixels of Transform and placed Composite can differ more. Nearest-neighbour Transform, translucent bases, masks, wrapped blur edges and fit/native placement still use the JS kernels.
- Levels, Curves and Invert use 8-bit lookup tables; Crop copies rows.
- JPEG export is plain by default; `optimise` is the opt-in.

### Added

- Automatic per-node cache across runs, keyed on the node's inputs, capped at 20 GB per graph with least-recently-used eviction. `--no-cache` or `CASCADE_NO_CACHE=1` turns it off; `CASCADE_CACHE_MIN_MS` (default 25) sets the cheapest node worth storing. Off for lock replays; `runStage` nodes are never cached.
- `cascade sweep` cooks the shared upstream once for all variants.
- Video chains fuse: clips are lazy and Encode builds one `-filter_complex`, so Source, Trim, Crossfade and Encode run as one ffmpeg call.
- Canvas and TypeScript load only when a graph needs them (faster cold start).

### Changed (shape)

- runtime: `runtime.ts` (2,827 lines) split into `runtimeTypes.ts` (node and connection shapes, cache plan), `runtimeAbort.ts` (abort signals, shell binding), `runtimeMaterialize.ts` (document to runtime nodes, validation), `runtimeTopology.ts` (ordering, dependencies, port naming) and `runtimePreflight.ts` (preflight and bundle diagnostics); `runtime.ts` keeps the runtime and graph classes (about 1,780 lines). No behaviour change; `createRuntime`, `PREFLIGHT_WARNING_CODES` and `runtimeValueCopies` are exported as before.
- One sharp loader (`server/src/runtime/sharp.ts`) for the CLI codec, the headless PNG writer and the media route; the message each caller shows when sharp is missing is unchanged.
- One hex-digest helper (`server/src/hash.ts`) for the single-update `createHash` sites; every key is byte-identical. Left on their own hashers on purpose: the multi-part digests (`nodeCacheStore` key builder, `headlessIo` addressed names, `stageSources`), and `builtins/media.ts` `hashText` (a different, 14-digit hash that names video and audio artefacts).
- Un-exported 21 values nothing outside their own file used; the unused-export ceiling goes 30 to 9. The nine left are the public `cascade/io` and `cascade/image` surface that commons nodes import.

### Size ratchet: raises recorded after the fact

Every raise of `SOURCE_LINES_CEILING` in `tests/architecture-size.test.ts` now carries a date. Only the last one (884180a, 105,100 to 105,200) had a `Ratchet-Raise:` trailer. These commits changed the ceiling without one (short sha, date, subject):

- d3b06e4 2026-11-26 cascade return and open --lock
- b0be2e0 2026-11-26 cascade cache ls|clear, context.graphFile
- f2d35dd 2026-11-26 cascade.core.Cache
- a43e803 2026-11-26 image channel nodes
- 6b67c19 2026-11-27 anim library
- 98fdfe8 2026-11-27 land review and check (sweep, look, ContactSheet, Measure, Diff)
- fc3cc94 2026-11-27 video Frames, Crop units
- b9d3e5b 2026-11-28 8-bit kernels
- 7bfd209 2026-11-28 libvips kernels
- e81f42f 2026-11-28 wasm-vips kernels in Studio
- 477e60d 2026-11-28 video fusion and media helpers
- 1b2fc2c 2026-11-28 video fusion (same change as 477e60d)

The ceiling comments no longer say the raises expire with the runtime.ts split: the split is done and is line-neutral (105,199 measured, ceiling 105,200).

## 0.19.0 — 2026-11-27

### Added

- `cascade sweep <graph> node.prop=a,b,c …`: renders every combination at preview size without editing the graph, then writes one labelled sheet and a JSON manifest (paths, timings). MCP verb `sweep`.
- `cascade look <graph>`: cooks the graph and writes one review sheet of every image output, labelled by node id. MCP verb `look`.
- `cascade.image.ContactSheet` takes a list of items, `fit` (contain or cover), `aspect`, `margin`, multi-line labels and JPEG output, leaves a blank cell for a missing file, and outputs its layout as `info`.
- `cascade.image.Measure`: per-channel mean, std, min and max, histogram, bounding box, alpha or ink area, row and column profiles, edge positions.
- `cascade.image.Diff`: mean abs, PSNR and SSIM scores, a heatmap, and the indices of changed frames in a list.
- `cascade.video` (optional library): Source, Frame, Trim, Concat, Crossfade, Retime, Loop, Gif, PerFrame (runs an image graph over every frame), Encode with presets `social-4x5` (1080×1350 H.264), `h264`, `prores4444`, `hevc-alpha`. A project lists `ffmpeg` and `ffprobe` in `commands` (and `cascade` for PerFrame).
- `cascade.audio` (optional library, needs `video`): Source (file, tone, silence), Mix, Fade, Loudness (EBU R128 two-pass), Mux.
- `cascade.video.Frames`: grabs frames from a clip at times, fractions or an even count, as a labelled list that `ContactSheet` takes through `items` (a contact sheet of a video is Frames → ContactSheet).
- Node aliases take `ports` ({old: new}) and rewire connections on `check --fix`.
- `cascade.image.Crop` gains `units` (px or fraction) and `rotate` (degrees, clockwise).
- `cascade.gen` (optional library): `Model`, one approval-gated paid model call (fal, Gemini, Magnific, Topaz) that reports provider, model, cost estimate and approval code and is cached by input; `Blender`, a headless still or sequence render of a `.blend` or script. Both print their report to the run log (`run --json` → `data.logs`).
- `cascade.anim` (optional library): Keyframes, Ease, Wiggle, TextAnimate (decode, typewriter, counter, clock), Sequence. `cascade.image.Text` takes `content` and `fade` inputs, so animated strings and fades wire straight in.

### Changed

- runtime: value checks, freezing and copies moved out of `runtime.ts` into `runtimeValues.ts` (no behaviour change).
- `cascade.image.ContactSheet` stays portable (it runs in Studio); video frames come from `cascade.video.Frames`.

### Fixed

- A debounced cook that throws (a cycle forced past validation) reports and goes idle instead of an unhandled rejection.

## 0.18.0 — 2026-11-27

### Added

- **HEVC HEIC decode on macOS**: when sharp's bundled libheif cannot decode a phone HEIC, the codec has `sips` write a temporary PNG and reads that, without a second orientation turn. Other platforms keep the error.
- **Node libraries**: each library under `src/nodes/` has a `library.json` manifest, `cascade.json` takes a `libraries` field, and `check` fails on a node from an undeclared optional library. A boundary test fails on imports outside core and declared dependencies.

- **Channel nodes**: `cascade.image.SplitChannels` (red, green, blue, alpha and luma as opaque grey images), `MergeChannels` (a grey image per channel, a base image and a fill colour; wire a Mask into alpha to cut a base out), `Invert` (colour, alpha or both) and `Feather` (blur a whole mask or only a cutout's alpha, up to 500 px). Golden fixtures `lib-chan-*` and unit tests cover them.

### Changed

- The HEIC-without-HEVC error no longer advises `sips -s format jpeg`: `sips` leaves the orientation 3 tag on upright pixels, so Cascade would turn the picture a second time. It now warns about orientation 3.

## 0.17.0 — 2026-11-26

### Added

- **`cascade.core.Cache`**: a keyed value store beside the graph. The runtime keys the whole upstream cone (module, resolved props, seed, wire keys, file content hashes), probes the host store before any cook and, on a hit, skips the upstream nodes nothing else reads. Modes `auto`, `read-only` (a miss fails before anything is spent) and `rebuild`; `protect` keeps an entry through `cache clear`. Outputs `value` and `cache` (state, key, path, size, created, seconds). Headless host only: Studio does not call the store yet, so the node passes through and reports `off`. A cone containing a Subnet, Input, Feedback or trigger node is `uncacheable`; values must be plain JSON plus file refs.
- **`cascade cache ls|clear <graph> [node] [--key] [--tree] [--force]`** and the MCP `cache` tool: entries live in `<graph>.cache/<node>/<key>/` with a `manifest.json` (format `cascade.cache`) that records parent keys, so layered caches clear as a tree. Protected entries need `--force`.
- **`context.graphFile`** on the headless host, so a node can place files beside the graph.
- **`cascade return`**: replays a lock and sends it to Cairn as a new asset version (`cairn assets version --graph --lock`). `cascade open --lock` opens the lock's node.

## 0.16.0 — 2026-11-26

### Added

- **Studio deep link at a node and frame**: `cascade open <graph> --node <id>
  --frame <n>` (and the MCP `open` tool's `node` and `frame`) print
  `/?graph=…&node=…&frame=…`. Studio selects that node (an id or a subnet path),
  centres the canvas on it, shows it in the viewer and seeks the timeline once
  the graph has cooked. An unknown node or out-of-range frame is ignored with a
  console warning. `lock=` is parsed but not acted on.
- **Shared API keys** (`@field/cascade-kit/keys`, `python/cascade_keys.py`): a
  key resolves from the process env, then `<project>/.env` (an override), then
  the shared store `~/Documents/Cascade/commons/.env`. `cascade doctor` gains an
  `api keys` line (names and sources, never values). See `doc/KIT.md`.
- **`cascade.image.Crop`**: a rectangle (`rect`), or `cover` a size around a
  focus point, shrinking by block averaging so a big photo is not aliased.
- **`cascade.image.Stack`**: N images in one pass. Blend modes (multiply,
  overprint at opacity < 1, screen, overlay, darken, lighten, difference, add)
  or exposure (mean, max, min, sum), with a per-layer `step` offset for smears.
- **`cascade.image.Folder`**: every file matching a pattern, natural order, as a
  `list` for Stack or Contact Sheet. New optional `assets.list(pattern)` on the
  headless host; a folder outside the project works through cascade.json `reads`.
- **`cascade.image.CairnAsset`**: an image by Cairn address
  (`cairn:asset/<id>@v5`, `@latest`, or bare for the newest), with Image's
  resolution modes. New optional `assets.resolve(address)` on the headless host
  (`cascade run`, MCP): it runs `cairn assets show <id> --json`, picks the
  version's file and copies it into `.cascade-cache/cairn/`, so no absolute path
  or `reads` entry is needed. Image assets only (other kinds error naming the
  kind); Studio has no resolver and errors clearly. The `show --json` shape is
  parsed tolerantly and was not checked against a real piece.
- **Composite `mask` input and `place` / `placeScale`** to put a layer on the
  canvas without a Transform of the whole source.
- Image node size caps raised from 4096 to 16384.

### Fixed

- **Composite alpha is now a source-over union** (`a1 + a2·t·(1 − a1)`), so an
  opaque base stays opaque under a transparent layer such as a Text node. It was
  a lerp to image2's alpha. Colour over an opaque base is unchanged; the 23
  composite goldens were re-captured because their inputs carry partial alpha.
- **Image path (round 3, lane A2)**: a source image is decoded once per run
  (a project file read by two Stacks and a Contact Sheet was decoded three
  times; the audit storyboard went from 40 decodes to 18), and Contact Sheet reads
  the pixels the host already holds. Resize and a plain resample that shrink by
  half or more are now area-averaged, not bilinear, so a big photo keeps its
  fine detail as tone; the `resize-scale` golden was re-captured on purpose.

### Added (round 3, image library)

- **`cascade.image.ExportBatch`** (headless only): many images to files with a
  name pattern (`{name}`, `{n:3}`, `{format}`), format (png, jpeg, webp, tiff,
  avif), `dpi` (`ppi` still works) and an ICC profile tag (sRGB, Adobe RGB,
  Display P3, generic CMYK), into `.cascade-cache/` or a cascade.json `writes`
  folder.
- **`cascade.image.Levels`, `Curves`, `Mask`, `Vignette`, `Frame`,
  `IccProof`**: black/white/gamma on a channel; monotone-spline curves per
  channel and master; a mask from luminance, a colour key, a rectangle or an
  ellipse with a feather (grey mask, or cutout as alpha); an elliptical or round
  vignette; a mat, bleed and crop-mark frame for print; a soft proof through a
  CMYK, Adobe RGB or P3 profile.
- **`assets.codec`** on the headless host (sharp): TIFF and AVIF are read by
  `Image` (EXIF orientation applied once), and ExportBatch and IccProof write
  and proof through it. A phone `.heic` (HEVC) cannot be decoded by sharp's
  libheif; the error says to convert with `sips`.
- **Folder `extensions`**: keep only `png,jpg,tif` of a pattern's matches.

### Changed

- **Node metadata contract.** Definition-v1 gains `category` (one of
  `NODE_CATEGORIES`: load, adjust, mask, composite, layout, type, generate,
  upscale, export, video, analysis, data, project) and `tags` (lower-case search
  words); the validator and JSON schema accept them. All 58 built-ins now carry a
  description, a category and a description on every prop, enforced by
  `tests/builtin-metadata.test.ts`.
- **`cascade help node` and MCP `node_help`** print description, category and
  tags, and take `--category <c>`, `--search "<words>"` (matches name, label,
  description and tags) and `--all`. `project` nodes and the `ntl-*`, `nc-*`,
  `vikos-*` families are hidden unless `--all` or `--category project`.
  `doc/NODE_REFERENCE.md` gains a by-category index, tags and a description column.
- Internal: `src/cli/verbs.ts` is back under 600 lines, the cold-start module
  ceiling is back to 3, and wall-clock timing tests moved to a `perf` project
  (`npm run verify -- --perf`).
- Internal (round 3, shape): 124 dead exports and functions removed with a
  dead-export ratchet (`node scripts/architecture.mjs --unused`); one
  `writeFileAtomic` for the four CLI staging writes; shared dialog and panel
  chrome (`DialogFrame`, `infoPanel.css`, `AnnotationOutputPorts`); one
  `TYPE_COMPONENTS` table in contracts instead of three; the core Null, Random,
  Remap, Merge and Select class nodes are gone and the same ids
  (`cascade.core.Null` and so on) resolve to the runtime definitions, so saved
  graphs load unchanged; a source-line ratchet in `tests/architecture-size.test.ts`.
- Node aliases: a definition's `replaces: [{ module, props?, set? }]` and a
  project `cascade.json` `aliases` map let a renamed or folded node keep old
  graphs working (prop renames, pinned values, one `node/deprecated-alias`
  warning per old id in `check`, `run`, `cook` and MCP; `help node` hides the old
  id and lists "Replaces"; `cascade check --fix` rewrites the graph). `ppi` also
  works for `dpi` and `go`/`approve` for `enabled`; ExportBatch uses it.
- Internal (round 3, Studio): `Canvas.svelte` 4,833 → 3,566 lines. Wires,
  port locating, drop handling, the grid, clipboard, subnet and node creation
  moved to `src/editor/canvas/`; the variadic fan-in written twice (drag and
  click) is one module. Studio behaviour is unchanged.

## 0.15.0 — 2026-11-16

### Added

- **Play/Pause in exported editors.** An editor section may declare
  `"playback": { "fps": 25, "frames": 100 }`. The exported editor then shows
  a Play/Pause button and a frame readout above the parameters. Playing steps
  the frame `cascade run --frames` steps, from 1 to `frames` and round again,
  at `fps`, and each frame cooks in the engine worker. When a cook is still
  running as the next frame comes due, the frames in between are skipped and
  never queued. It opens paused on frame 1. Parameter edits cook at the
  current frame, and so do exports. `fps` must be a positive number and
  `frames` a positive whole number, or the export stops and says which.
  Without `playback`, the editor is unchanged.

### Fixed

- **Studio's Viewer shows a cook as soon as it finishes.** It no longer waits
  for the next 100 ms check, so a slider drag updates the view about twice as
  often.

## 0.14.0 — 2026-11-16

### Added

- **GPU nodes write images in one call.** `cascade/gpu` adds
  `renderTarget(context, w, h)`, a node-cached `rgba8unorm` texture replaced
  when its size changes, and `writeTexture(context, texture)`, which reads it
  back and returns the `ImageRef` for an `image` output (needs
  `capabilities: ['gpu', 'assets']`). The same node renders in Studio and
  headless through Dawn. `cascade doctor` now checks headless WebGPU and names
  the adapter.
- **`cascade node move` (alias `node mv`, MCP `node_move`, op `node.move`).**
  Move existing nodes without removing and re-adding them: `--to <subnet|root>`
  rewires through subnet boundaries like `subnet move`, `--at x,y` places the
  first node and keeps the others' offsets, and both work in one step.
  Parameters, comments and wires stay. Moving between graph files is not
  covered.

### Fixed

- **`run --json --timeout` prints one envelope.** The supervising process also
  wrapped itself and printed a second, empty `{"ok":true,"data":null}` after
  the run's own. A killed run now prints `{"ok":false}` with the timeout.
  `node scripts/smoke-package.mjs --dawn` runs the Dawn render check without
  an environment variable.

### Changed

- **Studio's default port moves past a taken 3030.** `cascade` without
  `--port` tries the next free port; an explicit `--port` that is taken still
  errors.

## 0.13.0 — 2026-11-09

### Added

- **Browser player without chrome.** `mount(…, { chrome: false })`, or
  `player.html?chrome=0` in a plain iframe, shows the output alone on a
  transparent page: no dark frame, Play button or frame field. See
  `doc/WEB_PLAYER.md`.
- **Read-only roots outside the project.** `"reads": ["../other/data"]` in
  `cascade.json` lets file reads (`files`, `cascade/io`, Studio media) resolve
  into another folder by `..` or a symlink; writes there are still refused,
  and any other path out of the project still is. See "Reading another
  project's data" in `doc/PROJECT_AUTHORING.md`.
- **Named exports and a keyed cache for nodes.** `"writes": ["renders"]` in
  `cascade.json` lets the `files` capability write stably named files into a
  declared project folder beside `.cascade-cache/`. `files.cache.get(key)` /
  `files.cache.put(key, data)` (contract `KeyedCache`) keep entries under
  `.cascade-cache/keyed/<key>`, found again by key on the next run, where
  `cascade/io` names carry a content hash. `files.write` is now atomic, and
  normalises before its folder test, so `.cascade-cache/../x` is refused.
- **Node files may hold immutable module-level constants.** Helper functions
  were already allowed; `architecture/module-state` now also passes `const`s
  that cannot change (`const TAU = Math.PI * 2`, `[...] as const`,
  `Object.freeze({...})`, arrow-function helpers). `let`, `new Map()`, a bare
  array or object, a regex and other calls are still refused.

### Fixed

- **The browser player re-cooks only what changed.** `setProp`, `setInput`
  and each frame now cook the changed node and what lies downstream of it;
  an unchanged upstream node keeps its outputs (`reuse: "strict"`), so a
  paint prop no longer re-runs a slow data node above it.
- **`cascade render --workers` accepts a piece animated on twos.** Two frames
  whose node saved the same drawing land on one content-named cache file
  (`.cascade-cache/<node>.<hash>.png`); that is the same bytes, not a
  clobber, so the fixed-path probe no longer refuses it.

### Changed

- **`FileCapability` has a required `cache: KeyedCache` member.** A custom
  host that implements the `files` capability itself must now provide
  `cache.get(key)` and `cache.put(key, data)`; it no longer type-checks
  without them. Studio and the headless host already do.

### Known gaps

- **Ramp's stop editor and Image's file picker are not in Studio yet.** The
  definition-v1 port of the image nodes left them out. Graphs that already
  set them render unchanged.

## 0.12.0 — 2026-11-09

### Added

- **GPU nodes get the whole GPU, and can say what they need.** Studio and
  the headless host now ask for every limit the adapter allows instead of
  WebGPU's defaults: on an M3 Max, 4 GiB per storage binding instead of
  128 MiB, 1,024 workgroup invocations instead of 256, 32 KiB workgroup
  storage instead of 16, 10 storage buffers per stage instead of 8. A node
  may declare `gpuLimits` (`{ maxStorageBufferBindingSize: 512 * 2 ** 20 }`);
  on a GPU below it the node fails before cooking, naming the limit and what
  the GPU gives. An adapter that refuses its own ceiling still gets a device
  with the defaults.
- **Scrub number in the Inspector.** Every number field and each vector
  component drags anywhere on the field (at `scrub.ts`'s rates, Shift ×10,
  Cmd ÷10), with a tick ruler that slides under the pointer and stops at a
  declared min/max while that edge lights; hover shows the ruler and ‹ ›
  steppers; a click without a drag opens typing, and plain arithmetic
  (`320/2`, `10+5`) commits the number it works out to, not an expression. A
  sideways touch drag scrubs and a vertical one still scrolls. Middle-drag,
  label-drag and Alt-drag are unchanged. Vector fields are now text, so they
  take the same sums and arrow-key steps.
- **Scrub number on every node's vector parameters.** The vector components
  most nodes render through (CoreValue: `vec2`/`vec3`/`vec2i`… params and
  ports) are the same scrub field: drag anywhere, click to type `10+5`, ‹ ›
  and arrow-key steps, the ruler stopping at a declared range with the edge
  lit. A bounded component keeps its range hairline. Read-only values stay
  plain. Middle-, Alt- and label-drag and the Σ expression path are unchanged.
- **`cascade check` warns on nodes that have grown into a pipeline.**
  `shape/long-execute` when `execute` passes 150 lines; `shape/mixed-jobs`
  when one module loads, generates, colours, draws and exports (four of the
  five, or loading and exporting together), judged from the calls it makes.
  Advice only: the check still passes, `--strict` included, and `validate`
  and `run` stay quiet. Points at "Design the graph" in
  `doc/PROJECT_AUTHORING.md`.
- **Ladder variants as a Cairn choice card.** `cascade ladder … --cairn
  <vault dir>` (MCP `ladder` `cairn`) copies each variant to
  `<dir>/<id>-<nn>.png` in the Substrate vault and prints a `cairn:choice`
  fence (`--json`: `data.cairnChoice`): one option per variant, labelled with
  what it changed (`seed 42`, `hue=0.3`), its image relative to the vault
  (nearest `.obsidian` or `.git`, or `--vault`), and the value
  `pick:<id>:<n>`. Marcus taps a picture on his phone; the agent gets
  "Picked: … (pick:<id>:<n>)", runs `cascade pick <id> <n>` and replies with
  the locked image. At most 8 variants, refused before cooking. The loop is in
  AGENTS.md, `doc/CLI_REFERENCE.md` and the `cascade new` template.
- **`cascade share`: output reaches people as a link.** `cascade share
  <graph | site-directory> [--name <slug>]` exports the editor (or takes a
  static directory with an `index.html`) into a scratch directory, with the
  export allowlist and leak scan, deploys it to the Vercel project
  `cascade-<slug>` and prints the production URL (`data.url` with `--json`).
  Each share is recorded in the project's `shares.json`. Public unless
  `--protected`. Also the MCP tool `share`. The deploy step is a `Deployer`
  (`deployVercel` in `editorExport.ts`), which tests stub; `cascade export
  --deploy vercel` uses the same one and now checks the production alias
  Vercel reports rather than assuming `<project>.vercel.app`.

### Changed

- **`git push` runs a pre-push gate.** `npm install` points the checkout's
  hooks at `.githooks/`; a push whose commits touch code runs
  `verify --push`: types, node reference, architecture, svelte-check in
  parallel, and the tests related to the pushed files, without the
  load-sensitive `tests/performance/` timings. 10.8 s for a Studio change,
  10–14 s for a `Graph.ts` change on a loaded machine. A push of docs alone
  skips it; `--no-verify` skips it once.
- **The test suite runs in about 13 s, down from 18 s.** Studio imported
  Lucide through its `@lucide/svelte` barrel, which loads every icon: 4.8 s
  of module loading in each component test file and on every dev-server
  cold start. Icons are now imported one by one
  (`@lucide/svelte/icons/<name>`), and an architecture test fails if the
  barrel comes back. The Studio bundle stays inside its budget.
- **Independent nodes cook at once in a headless run.** A project with a
  warm stage worker gets a small pool of them (2–4, sized from cores and
  memory; `exec.stages.workers` or `CASCADE_STAGE_WORKERS` sets it, a
  `cascade render` worker keeps one), and the run cooks that many nodes at
  once, a node only after everything it reads. Nodes still start in
  topological order, so the run trace's order is the same every run, and a
  stage call or log line goes to the node that made it. cloud-plots
  `morph.cascade`, cold (Python cache missed), frames 101–107: 873 → 271 ms a
  frame with 4 workers, the four renders overlapping; the first frame, which
  starts the workers, 6.3 → 5.1 s. Runtime option `concurrency` (default 1);
  feedback, trigger-wired and GPU nodes still cook alone.
- **The runtime stops copying values.** A value a node hands to `set()` is
  checked and deep-frozen where it stands (`values: "freeze"`, the default)
  instead of being cloned, and every later read (the `node:output` event,
  `getOutputs`, a run's result, `inspect()`, the next node's input) is that
  same value rather than another copy. `cascade run` uses `values: "trust"`:
  the top-level type is checked and the value frozen shallowly, its contents
  are not walked. `run --frames` works out which ports to save once per run
  instead of calling `inspect()` every frame. A 1M-point plain array through
  three nodes: 1,335 → 8 ms a frame under `trust` (105 ms under `freeze`),
  `inspect()` 427 → 0 ms. A node that mutates a plain array or object after
  handing it to `set()` now throws; it used to change nothing.
- **The image library is definition-v1 and runs everywhere.** Color,
  Checkers, Noise, Ramp, Text, File (`cascade.image.Image`), Blur, Normal Map,
  Resize, Transform and Composite were Studio classes over `ImageNodeBase`;
  they are portable built-ins in `packages/runtime` with the same module ids,
  ports and props, so saved graphs load unchanged and now also run under
  `cascade run`/`render`, MCP, exported editors and the web player. Images pass
  between them through the in-memory image contract; in Studio they stay in
  the page (`.cascade-studio/…` paths the Viewer draws from memory) rather than
  becoming files. 53 golden fixtures captured on the class nodes render pixel
  for pixel the same on the runtime and in Studio. A colour saved as
  `{ r, g, b, a }` reads as the four-component colour on load
  (`Color.upgrade`). Noise no longer fetches simplex-noise from esm.sh (4.0.3
  is vendored). Text takes a project font file in `font` and falls back to
  sans-serif when it is missing. The Ramp's stops edit as JSON in the
  Parameters section rather than with the ramp widget, and File's path is a
  text field. A dynamic node that read an `ImageBuffer` from these ports now
  gets an `ImageRef`.
- **Contact Sheet and the assertions are in Studio.** `cascade.image.ContactSheet`
  is in the Image library's Composite category and `cascade.assert.*` has its
  own Assert library. The assertions are portable now (Not Blank takes kept
  pixels or decodes with `DecompressionStream`), so they live in the runtime's
  built-in list and `src/cli/assertNodes.ts` and the headless-only list are
  gone. Their bodies load lazily: Studio's first-paint JS went down, 969,706 →
  964,958 B, with the class library and `ImageBuffer` gone; the budget is
  lowered to match.
- **Studio paints the viewed node first.** After the Viewer's node cooks,
  nothing outside its upstream starts until the Viewer has shown the new
  picture (image loaded, then a frame; at most 300 ms), and while a slider
  is held or a number field scrubs, only the viewed node's upstream cooks:
  the rest waits for release. field-logo hue slider, input to painted:
  440 → 141 ms median; a held drag no longer runs watercolor (~300 ms long
  task) at all until release. Studio only (`src/editor/stores/viewedFirstCook.ts`);
  the CLI and the scheduler are unchanged.
- **Smaller Studio first paint.** The Agent, Definition, Node Info and
  Timeline panels load when their panel is created, and marked + DOMPurify
  load with the Agent panel or the first text annotation (which shows plain
  text for that moment). First-paint JS 1,135,042 → 968,597 B (gzip 325 →
  273 KB), CSS 239,446 → 223,490 B. `scripts/bundle-budget.mjs` now counts
  the chunks the entry modulepreloads too, and its budgets are lowered to the
  new size plus 25 KB of JS and 10 KB of CSS headroom.
- **Faster dev loop.** `npm run build:cli` skips the package build when
  every `packages/*/dist` is newer than its sources (3.5 → 2.0 s; `--force`
  rebuilds). Vitest runs two projects, `node` and `studio` (the Svelte
  plugin only where components are tested): `vitest run --project node` is
  1,767 tests in ~10 s against ~18 s for the whole suite, which `verify`
  still runs in full; `verify --fast` uses the node project when nothing
  Studio-side changed. The plain-tsc gates in `verify` run on TypeScript 7
  (`typescript7` devDependency), same errors per file, src + tests 3.0 →
  0.4 s; the build, the CLI's node compiler and svelte-check stay on
  TypeScript 6.
- **Intermediate images encode six times faster headlessly.** `saveImage`
  (`cascade/io`) and `writeImage` (`cascade/image`) hand a canvas to the
  headless host as pixels, and it writes a lossless PNG at zlib level 1
  through sharp instead of Skia's default encoder: 157 → 26 ms per 1024²
  image. field-logo renders at 887 ms a frame instead of 1,791, with
  pixel-identical outputs. The CLI now bundles `cascade/io` from its own
  install, as it already did `cascade/image`, so a sketch pinned to an older
  package gets it too. New optional `IoBridge.keep` and
  `AssetCapability.keepImage`; Studio and the browser player are unchanged.
- **Images pass between nodes in memory under `cascade run`/`render`.** The
  headless host holds an intermediate's pixels (`ImagePixels` in contracts:
  RGBA8, sRGB, unpremultiplied), names its file by their hash and writes the
  level-1 PNG behind the run; `readImage`/`loadBitmap` get those pixels back
  with no read and no decode (`AssetCapability.imagePixels`,
  `IoBridge.pixels`). Every file reader still finds a whole file: Python stage
  calls, `assets.read`, server nodes, the end of a run, freeze/lock/ladder all
  wait for the write behind. Saved outputs are encoded from the pixels at
  full compression (zlib 6, adaptive filtering), not copied from the
  intermediate. field-logo 887 → 834 ms a frame (1,791 before round 2),
  outputs pixel-identical; what remains is the nodes' own pixel loops. The
  contract is in `doc/PROJECT_AUTHORING.md`, "How an image travels between
  nodes".
- **`cascade render` workers start Python during the probe frames.** Each
  worker process starts the project's warm Python worker as it boots
  (`installProjectStages(…, { prewarm: true })`, `PythonWorker.warm()`), so
  the interpreter start and imports overlap the first two serial frames
  instead of following them. A project whose worker takes 3 s to import
  renders 24 frames on 4 workers in 4.0 s instead of 7.0. A worker whose
  interpreter cannot start now fails the call that needs it instead of
  crashing the process. `run --frames` over 30 frames prints one line naming
  `cascade render` for the same range.
- **Run traces time the frame and the save.** Each run in
  `.cascade/runs/*.json` has `ms` (the cook), `frameMs` (to outputs on disk)
  and `saveMs` (the difference), so a slow save shows without a profiler
  (field-logo now: 747 ms cook, 82 ms save a frame).

### Fixed

- **`run --frames … --mp4` with an absolute `--out`.** ffmpeg was handed the
  project root joined to the absolute sequence path and found no files; the
  sequence is now resolved, not joined.
- **`cascade doctor` fails a project whose stages cannot import numpy.** With
  no `python` environment declared, a stage source importing numpy and an
  interpreter without it is a `stage imports` failure naming the file and the
  fix. cloud-wall and cloud-volumes passed doctor and could not render.

### Known gaps

- **Ramp's stop editor and Image's file picker are not in Studio yet.** The
  definition-v1 port of the image nodes left them out. Graphs that already
  set them render unchanged.

## 0.11.0 — 2026-11-07

### Added

- **`cascade/image`: one node body for the browser and headless.** A
  portable node declaring `capabilities: ['assets']` draws on `surface()` /
  `createCanvas()` (the realm's `OffscreenCanvas` in Studio and an exported
  editor, Skia's under `cascade run`/`render`/MCP), reads with `readImage` /
  `readBytes` and writes with `writeImage` through the assets capability (the
  host picks the stored path), and registers fonts with `registerFont`
  (`FontFace` in a browser realm, Skia's `GlobalFonts` headless). No canvas or
  no declared `assets` is refused with a sentence. Resolved from Cascade's own
  install by Studio, the editor export, the web player and the CLI. This was
  the missing browser image contract that kept commons nodes headless-only:
  commons `plotter-social` (plotter, social-layout, foil ported; source
  frozen) now exports as an editor, and renders pixel-identically to the old
  server nodes headless. `cascade freeze --fields path,...` on an image output
  now ships the image file with the snapshot.
- **The sketch kit, `@field/cascade-kit` (`packages/kit`).** One package for
  what the sketch projects kept rebuilding: OKLCH colour and gamut mapping,
  k-means palettes in OKLab, seeded random (`Rng`, mulberry32, Python-equal
  `hashParts`) and noise, paper, pen plot documents for a 0.1 mm pen, frames
  to MP4, Cairn and Observatory snapshot loaders, and a disk cache keyed on
  the code's import closure. Each module's tests pin it to the exact bits of
  the copies it replaces. `cascade-kit nodes <provider>` writes the stubs for
  using another project's nodes from a `file:` dependency, replacing the
  `shared/` symlink and hand-copied stubs; `--check` reports drift. Outside the
  core: Cascade does not import it and the published package does not ship
  it. See `doc/KIT.md`. cloud-volumes, commons and cairn-strata-hd use it.
- **`npm run verify`, one gate for everything.** Packages build, types for
  src, tests and server, `check:packages`, svelte-check, vitest, the package
  tests (192, outside `test:run` until now) and a Studio bundle budget, in
  order, stopping at the first failure; `verify:fast` for the edit loop.
  Architecture ratchets in `tests/architecture-*.test.ts`: the layer rules
  from ARCHITECTURE.md, no new import cycle, no new file over 750 lines, no
  unimported source file, duplicated lines capped. `build-node-reference
  --check` fails on a stale `doc/NODE_REFERENCE.md`.
- **Ladder, pick, lock.** `cascade ladder <graph> <node> --name
  --vary node.prop=a,b,c | --seeds a,b,c` cooks three to five variants from
  the stored code and writes each image, a labelled contact sheet and
  `ladders/<id>.json` (per variant: graph, params, seed, inputs, output
  fingerprint; the code and git commit once). `cascade pick <ladder> <n>`
  writes the lock from that record at approval without cooking again, so
  `cascade replay` reproduces the approved image pixel for pixel with no
  worktree. Both are MCP tools (`ladder`, `pick`). New built-in
  `cascade.image.ContactSheet` (definition-v1, headless; not yet in Studio):
  images in, one labelled grid out.
- **`cascade run --out`, outputs as files.** A still run with `--out <dir>`
  copies each image output to `<dir>/<node>[.<port>].<ext>` (it was ignored
  without `--frames`), and `run --json` lists every image output with its file
  in `data.images`. A node with several image outputs writes one file per port
  instead of overwriting itself; a `cascade.core.Null` passing an image counts
  as an output; `--out-node <id>` (repeatable, MCP `outNodes`) saves a
  mid-graph node as well; an absolute `--out` is accepted.
- **Assertion nodes, `cascade.assert.Range`, `Equals`, `True` and
  `NotBlank`.** A check in the graph that fails `cascade run` (exit 1, and
  `run --json` gives `error.message: "Assertion failed in \"<node>\" …"`)
  when it does not hold: a value in a range, equal to an expected JSON value,
  true, or an image (PNG/PPM) that is not one flat colour or fully
  transparent. Each passes its input through. Headless only for now: the CLI
  registers them, Studio does not (its entry bundle has no room) and shows
  them unresolved. Listed in `doc/NODE_REFERENCE.md`.
- **MCP: the project directory per call.** Every tool takes an optional
  `project`; the call's paths resolve against it and may not leave it, and
  CLI-backed tools run there. One server started in commons can work on any
  sketch. See `doc/MCP.md`.
- **`cascade help node [<type>]`, node docs from the package.** Prints a node
  type's inputs, props and outputs (type, default, range, description), where
  it runs and its capabilities, from the definitions bundled in the CLI or
  read statically from the project's `nodes/`; without a type, lists every
  type. Short names work (`Circle`, `NotBlank`); a typo gets suggestions; a
  class-based Studio node says so and points at the shipped
  `doc/NODE_REFERENCE.md`. `--json`, and MCP `node_help`.
- **Debug output in the run trace, and `--env`.** What a node prints while it
  cooks (console, and its Python stages' stderr, which was shown only with
  `--verbose`) is kept per node in `.cascade/runs/…json` and in
  `run --json` as `data.logs`. A failed run now writes its trace too and
  names it in the error. `cascade run|render --env NAME=value` (MCP `env`)
  sets a variable for the run's stages and render workers without a shell
  prefix; the trace records the names only.
- **A declared Python environment for stages, and `cascade doctor`.**
  `cascade.json` `"python": { "requirements": ["numpy", "Pillow"] }` (or a
  requirements file) declares what a project's stages import; `cascade
  doctor --fix` builds a venv for it in `.cascade-cache/python/venv`, never
  system-wide, and stages then run under it instead of a bare `python3`. A
  stage call with the environment missing or stale fails naming the fix,
  not later on an ImportError. `cascade doctor` (MCP `doctor`) also checks
  the stage interpreter, ffmpeg and the headless canvas.

### Removed

- **The Studio's single-file HTML export (File > Export…, ⌘E).** It ran a
  third, minimal engine that understood neither definition-v1, expressions
  nor animation. `cascade build` exports the browser player and `cascade
  export` the shareable editor; the other exports are unchanged. Five unused Studio components and the code-history store only
  they used are gone too.

### Changed

- **The CLI starts in 30 ms, not 300.** Each verb's handler loads when the
  verb runs and the published bundle is split, so `cascade --version`, the
  graph commands and every child the MCP server spawns no longer load the
  engine, TypeScript, esbuild, sharp and express first (start-up: 3 modules,
  was 225; `--version` 29 ms and 46 MB, was 286 ms and 155 MB).
- **One verb table, `src/cli/verbs.ts`.** Dispatch, `--help`, `--json`
  handling, the graph commands' options and the MCP tools all read it, so a
  new verb is one row, its handler and its line in `doc/CLI_REFERENCE.md`,
  which now lists every command.
- `cascade graph list` skips `renders/` and `out/`.
- The `.cascade` compact formatter has one copy, `formatCompactJSON` in
  `cascade/contracts`, used by Studio, the server and the CLI; the server and
  CLI share one atomic-write helper.
- **The stage cache is on by default for node cooks.** A stage called from a
  node's cook through `cascade/stage` is treated as pure and cached on its
  code, arguments and input file bytes; a panel's `api.runStage` call is an
  action and is not cached unless declared. A re-cook of
  cloud-plots/relief.cascade went from 4.2 s to 0.45 s (all 17 stage calls
  hit; no Python started). Opt a stage out with
  `exec.stages.cache.exclude`, or everything with `"cache": false`; see
  "The stage cache default" in `doc/PROJECT_AUTHORING.md`.

### Fixed

- **A node fed a different image of the same size re-cooks.** The input
  fingerprint sampled three values of a typed array and only the dimensions of
  an image, so two same-size images looked identical and a clean node kept
  its old picture. A connected input is now keyed by its producer's output
  version (O(1), exact), and a value set directly on a port is hashed in full.
- The node and graph file watchers take an injected clock and watcher, and
  their tests no longer sleep on real FSEvents; they had failed in every
  loaded full run.
- The MCP `locks` tool always answered "no locks command yet": the lock tools
  probed `cascade --help` first and the probe never matched. The probe is
  gone, so `lock`, `replay` and `locks` also spawn one process instead of two.

## 0.10.2 — 2026-11-06

### Added

- **`cascade render`: an animation across worker processes.** `cascade render
  <graph> --node <id> [--frames <range>] [--workers N]` splits the range across
  processes (default: cores minus a few), each pulling contiguous batches from
  one queue, and writes the same `<out>/<node>.<frame>.<ext>` sequence a serial
  `run --frames` writes. A node that writes every frame to one fixed file is
  refused before the other workers start: the first worker renders the first
  two frames alone, and two frames on one path stop the render with the node
  and the path. 144 ripple frames at 540 px on a shared 16-core machine at load
  33-44: 59 s serial, 8-14 s on 8-12 workers, frames byte-identical to the
  serial render.
- **Preview by default.** An animation render also encodes
  `<out>/<node>.preview.mp4`, half size, H.264 yuv420p with faststart.
  `--final` encodes `<node>.mp4` at full size, `--prores` adds a ProRes
  `<node>.mov` (4444 with alpha when the frames have any, else 422 HQ),
  `--no-video` skips it. ffmpeg is checked before the render, not after.
- **Progress and ETA.** One line every N frames (`--progress N`, default about
  twenty a render), and the same as a note on a Cairn job with `--job <id>` or
  `CAIRN_JOB` (`cairn jobs update <id> --note`).

### Fixed

- **Project nodes compile atomically.** The bundle is written beside its name
  and renamed into place, so processes compiling the same node at once never
  import a half-written file.

## 0.10.1 — 2026-10-12

### Fixed

- **A phone never scales the editor page.** The viewport is fixed at the
  device width (`maximum-scale=1`). iOS ignores `user-scalable=no`, so the shell
  also blocks Safari's gesture events and two-finger moves outside the preview,
  and sets `touch-action: manipulation` on controls so a double-tap on a button
  does not zoom. Pinching the preview still zooms the preview. The page clips
  any horizontal overflow, and the header truncates within the screen width.

### Added

- **Fonts in exported editors.** `editor.fonts` lists OFL-1.1 fonts that
  `cascade export` ships and loads in the page and the engine worker, so
  canvas and panel text draw with the project's font. Other licences and
  `licensed/` files are refused.
- **`cascade export --deploy vercel --public`** for an editor meant to be
  public: an anonymously readable site is reported as intended instead of
  failing the deploy.

## 0.10.0 — 2026-10-12

### Added

- **The timeline is saved with the graph.** `timeline: { fps, start, end,
  loop }` in the document: Studio's Timeline opens on it and writes it back,
  the runtime uses its fps, and `cascade run --frames timeline` renders its
  range.
- **`run --frames … --mp4 <file> [--crf N]`** encodes the rendered sequence
  with ffmpeg as H.264 yuv420p at the run's fps, and reports it as `video` in
  the `--json` manifest.
- **Stage cache keys Cascade owns.** Every Python stage call, Studio or
  headless, is keyed on the stage code (a hash of `exec.stages.sources`), the
  arguments with input files replaced by their content hash, and the Cascade
  version, and its cache state (`hit`, `miss`, `off`) and key are reported on
  every call: in the server log, in `run --json` under `stages`, and in the run
  trace. `exec.stages.cache` turns on a core result cache that verifies the
  files a stored result names before serving it.
- **Run traces.** Every `cascade run` writes `.cascade/runs/<time>-<graph>.json`
  with each node's time and its stage calls. `run --json` works without
  `--frames`.
- **Seeds.** `context.seed` (from the document's `seed` and the node id) and
  `context.random()` in both hosts; `cascade run --seed N`.
- **`cascade parity <graph> [--node] [--tolerance] [--json]`** cooks headless
  twice and through Studio's executor with caches off and reports every node
  output side by side.
- **Locks and replay.** `cascade lock <graph> <node> --name <name>` records one
  render in `locks/<id>.json`: the graph as cooked, every prop and seed, input
  file hashes, the project's source code (stored by hash in
  `.cascade/objects/`), versions and git state, and a fingerprint of every
  output. `cascade replay <id>` rebuilds that code in a throwaway copy of the
  project and compares fingerprints, without a worktree; `--live` uses the
  current code instead. `cascade lock verify` replays every lock and
  `cascade locks` lists them. All take `--json`.

- **`cascade serve`.** `start | stop | restart | status | logs | install |
  uninstall [project]` runs Studio as a supervised background service: one
  lock, record and log per project under `~/.cascade/serve/`, restart with
  backoff after a crash, and a stop that takes the Python worker with it.
  `status --json` reports port, actual host, pids, uptime, version and worker
  state. `install` writes and loads a macOS launchd job.
- **Host fallback.** When `--host` does not resolve (a MagicDNS name while
  Tailscale is down) or is not on this machine (`EADDRNOTAVAIL`), Studio binds
  `127.0.0.1` (or `--fallback-host`, repeatable) instead of crashing, and moves
  back to the preferred host when it returns.
- **Graph editing from the CLI.** `cascade graph create|read|list`, `node add|rm`, `connect`, `disconnect`, `set` (value, `--expr`, `--key frame=value`, `--unset`), `subnet create|move|dissolve` and `cascade edit` for a batch. Each edit is checked with the same code as `cascade check`, written atomically in the file's own formatting, and leaves a minimal diff: an edit and its inverse leave the file byte-identical. New nodes get stable kebab-case ids and are placed along the graph's flow when wired; wires across a subnet boundary go through named `Input`/`Output` nodes. See `doc/CLI_REFERENCE.md`.
- **`--json` on every command**: one `{ ok, data, warnings }` envelope on stdout.
- **`cascade mcp`**: the same operations as MCP tools over stdio (graph read/list, node add/remove, connect, set, subnets, check, cook, render, export; lock and replay once they land). See `doc/MCP.md`.
- The editing API (`GraphEditor`, `readGraph`, the operation types) is exported from `@field/cascade/runtime`.

### Changed

- `cascade run --frames --json` prints its manifest inside the envelope, as `data`, rather than at the top level.

### Fixed

- **Headless frame renders no longer start Python per stage per frame.**
  `cascade run` uses the project's warm worker for the whole run, and frames
  after the first re-cook only what the frame changed (`reuse: "strict"`;
  `--fresh` cooks everything). cloud-plots' morph, frames 1–60: 588 s to 5 s,
  byte-identical.

- **An edited stage no longer runs its old code in a live Studio.** The warm
  Python worker restarts before the next request when its stage sources
  change, with Python's bytecode cache keyed by the code hash so a quick
  same-length edit is not served from an old `.pyc`.

- **A failed build keeps the previous `dist/`.** `npm run build` and
  `build:cli` build into `.dist-staging/` and swap it in only when every step
  passed; the log names the step that failed.

## 0.9.2 — 2026-10-12

### Added

- **Exported editors work on phones.** The preview is full width at the top,
  with pinch, pan and double-tap to fit. Controls sit in a bottom sheet with
  three snap points and folded groups, sized for thumbs (44 px targets, 16 px
  text, steppers). The header is one row with a ⋯ menu. Safe-area insets and
  `100dvh` keep everything clear of Safari's toolbar. Exports and scenes use the
  share sheet, with a download as the fallback. Landscape uses a side panel, and
  desktop is unchanged.
- **`editor.peek` and `editor.draft`.** These choose the controls kept in reach
  at the sheet's lowest point, and the values cooked while a slider is dragged
  (a lower density, say).

## 0.9.1 — 2026-10-11

### Added

- **Share from the Inspector.** Studio's Inspector has a `share` toggle per
  parameter that publishes it to the exported editor, with label, group and
  min/max/step fields.

### Changed

- **The exported editor cooks in a module worker** (`editor-worker.js`), so a
  slow stage no longer freezes the page while someone drags a slider.

### Fixed

- **A fresh tree builds.** `npm run build` compiles the workspace packages
  before vite, and no longer leaves `dist/` without a CLI.

## 0.9.0 — 2026-10-11

### Added

- **Shareable editors (0.9.0).** `cascade export <graph> --out <dir>` builds a
  static editor site from a graph's new `editor` section. It has the published
  parameters (with a UI generated from their types), presets, scene files, one
  export button per declared output, and a read-only inspect view of every
  stage. `--plan` prints the manifest without building, and
  `--deploy vercel` deploys the site and checks that Vercel Authentication is
  on.

  The export is an allowlist. It ships the subgraph the outputs need and the
  selected assets, and nothing else. It refuses Python and dynamic nodes,
  wired-in live sources, `licensed/`, hidden and gitignored files. It scans the
  built site for credentials, local paths and backend URLs.
  `cascade freeze` snapshots chosen fields of a live source, and
  `cascade publish` marks a prop as a parameter. Scenes (`*.scene.json`) open
  in the editor, in Studio (File › Open/Save Scene) and in the CLI
  (`cascade scene`, `cascade run --scene --write`), with versioned,
  degrade-gracefully matching.

  The runtime gains `run({ reuse: true })`, an early cutoff for hosts that
  re-run on every edit, and `cascade.core.Frozen`. Node definitions gain
  `source: "live"`. See `doc/EDITOR_EXPORT.md`.

- **Bundle ports.** A node can export one `bundle` port carrying named fields
  instead of a dozen loose outputs. A producer declares `fields` (name to type)
  and an optional `schema`; a consumer declares the `fields` it reads, sees only
  those, and in Studio re-cooks only when one of them changed (per-field
  versions on top of early cutoff). Expressions read a wired bundle's fields
  with `ch("format.dpi")`. `cascade.core.Pick` and `cascade.core.Pack` convert
  between bundles and single values. `cascade check` reports unknown fields with
  the nearest declared name, and refuses an absolute read of another node's
  bundle. Studio draws a bundle as one neutral port whose hover and Inspector
  list its fields and values. Bundles reach Python stages as dicts. See
  "Bundle ports" in `doc/PROJECT_AUTHORING.md`.

- **Node previews on the canvas.** A project that sets
  `settings.nodePreviews: true` in `cascade.json` shows each node's first
  output as a readable preview card on the graph, refreshed per node cook. The
  same settings can carry a `workspace` used as the first-open dock layout when
  the browser has none saved; a layout that fails to load falls back to the
  built-in one.

- **Groups own their contents.** A group frame keeps an explicit
  `containedElements` list, separate from subnet parenting. Drag the frame
  header to move its members (nested contents move once); drop an item's
  centre inside a frame to add it, outside to remove it, and the smallest
  enclosing frame wins. The target frame highlights before release, and
  membership and positions share one undo step. Deleting a frame leaves its
  contents. View → Clean Up Layout now treats each group as a cluster: it lays
  out members first, fits the frame, then places the groups.

- **The Agent console keeps a Codex conversation, and panels can hand it a
  draft.** A Codex console resumes the thread id from `thread.started`, so
  later prompts continue one conversation per sketch as Claude's do; project
  `--sandbox` flags are normalised for `exec resume`. Codex item events
  (assistant messages, commands with their output, file changes) render in the
  console. Project panels get `api.openAgent(prompt)`, which opens the Agent
  panel with a draft to review and send, never sending it.

### Changed

- **Dragging a node re-renders only what moved.** Each node reads its position
  through its own motion store, and the graph is published once when the drag
  ends rather than copied every frame. At 100 nodes a pointer move costs 1.6 ms
  of script instead of 8.9 (5.6 ms of task time instead of 13.1).

- **Node drags apply once per frame.** Moving a node or a selection batches
  pointer moves to one update per animation frame instead of one per event.

- **Identical output stops invalidating the graph below it.** A node that
  re-cooks and commits the same values (compared structurally; the same
  object reference counts as changed, since it may be mutated in place) keeps
  its output version, and a node stale only because of that upstream re-cook
  is skipped. A node whose own parameters, code or wiring changed always
  cooks, and `node.earlyCutoff = false` opts a node out. The cook status
  carries the count as `cutOff`. Python projects get the matching half by
  keying their stage cache on content; cloud-plots does (see its
  `runtime/node_cli.py`). There, a no-op edit to `area-filter-mask` now costs
  2 stage calls and 47 ms instead of 13 calls and 866 ms.

- **What a Viewer shows cooks first.** A pass ran in plain topological order,
  so a sink nobody was looking at (an export, a plot check, the mockup) could
  run ahead of the node on screen. Now the selected or pinned node of each open
  Viewer and everything it depends on cook first, and the rest of the pass runs
  after, in the same order as before. With no Viewer (the CLI, tests, cook-all)
  nothing changes. On cloud-plots, a Viewer on `hatch-curves` showed its result
  after 3.4 s instead of 7.4 s on a cold cook.

- **An edit cancels the stage it supersedes.** Changing a parameter while a
  long Python stage runs used to wait for that stage, and then for every
  request queued behind it. Now the superseded cook is aborted: its request is
  withdrawn from the worker (dropped if queued, interrupted with SIGINT if
  running, killed if it does not answer), its result is never applied, and the
  pass restarts from the edit. The cook strip shows how many cooks were
  superseded. Measured on cloud-plots, an edit during a 12 s stage now lands in
  0.6 s instead of 10.9 s. Project workers should answer an interrupt with
  `{"cancelled": true}` to stay warm; see `doc/PROJECT_AUTHORING.md`.

### Fixed

- **Three wire and runtime fixes.** Studio's browser-shell adapter sends
  execution options (stdin, timeout, cwd, env) at the top level of the
  `/api/shell` body again; nested under `options` the route dropped them. A
  Switch node's `index` is a document prop, serializes, and re-routes on cook.
  Project CLI instances of one module share a single executor build, so one
  cannot import the `.mjs` while another rewrites it.

## 0.8.0 — 2026-10-10

### Added

- **Number fields scrub.** Middle-drag any numeric field (vector components,
  ints, a scalar's number box, colour channels) to drag its value, Houdini
  style. On a trackpad, drag the X/Y/Z letter or the parameter's name, or
  Option-drag the field. Shift is 10× coarser, Cmd/Ctrl 10× finer, Esc restores
  the start value, and a whole drag is one undo step. Vectors with a range show
  a hairline marking where the value sits.
- **Drag a node onto a Viewer to pin it there.** Drag a node out of the graph
  panel, or Cmd-drag it, and drop it on a Viewer: the Viewer shows that node and
  locks to it. Click the lock to follow the selection again. Each Viewer locks
  on its own, and locks survive a reload.

### Changed

- **The graph stays calm until you select.** Wires idle at half opacity. A
  selection brings its node and wires to full strength and fades the rest;
  hover previews the same. Wires now draw under nodes, so they no longer cross
  names or take clicks. The levels are the `--graph-*` variables in
  `src/editor/theme.css`.
- **Dragging a parameter's name into the agent console is now Option-drag**,
  because a plain drag on the name scrubs.

### Fixed

- **The workspace stays as you left it.** Panel layout, every Viewer and what
  each one is pinned to are saved with the project, beside the graph as
  `<name>.workspace.json`, on every change rather than every 30 s. Before, one
  browser key held the layout for every project on the same host and port, so
  opening another project unpinned your Viewers, a reload soon after arranging
  lost the arrangement, and `localhost`, `127.0.0.1` and a Tailscale name each
  had their own layout. A pinned node that is not in the loaded graph now shows
  as missing and keeps the pin, instead of the Viewer quietly following the
  selection. A layout that fails to restore is kept as
  `<name>.workspace.failed.json`.
- **Studio no longer wakes the GPU while idle.** The Viewer requested an
  animation frame on every frame whenever anything was on display, which kept
  the compositor ticking at display rate. It now redraws on a cook or a
  selection change and stops while the tab is hidden: 10 s idle went from 1,250
  frame callbacks to none.
- **A scrub label no longer throws when its node goes null on teardown.**
- **The Pinterest extension no longer puts Save buttons over canvases.** Studio
  sets `<meta name="pinterest" content="nopin">`.

## 0.7.1 — 2026-09-12

### Added

- **File > Open lists the graphs on the machine running the server.** It called
  the browser's file picker, which lists the machine in front of you — opened
  from Goa while the project sat in London, three of four graphs were
  unreachable. `GET /api/graph` already returned them; the menu had never caught
  up. The local picker remains, behind "Open from this computer…".
- **`cascade run --node <id>`**, repeatable, naming which output nodes to
  render. `--entry-node` did most of this and was unfindable, because "entry
  node" reads as *start here* rather than *render this*. One named node narrows
  the cook as well as the saving; several narrow the saving.

### Fixed

- **The `files` capability resolves symlinks before deciding a path is inside
  the project.** `path.resolve` normalises `..` and does not follow links, so a
  project containing `cache -> /somewhere/else` read outside itself. Containment
  rather than a ban: a link that stays inside the project still works.

## 0.7.0 — 2026-09-12

### Removed

- **The dynamic executor.** `cascade run` had a second execution path: when the
  deterministic runtime declined a graph, the CLI built a Studio `Graph`,
  compiled each node with esbuild and cooked it through the class-based
  scheduler. About 160 lines of second implementation, with behaviour that
  differed from the one every other surface uses.

  Removed on a measurement: all nine graphs across six sketches either render
  through the deterministic runtime or are refused by the runtime's own
  `runtime/preflight-environment` for declaring `runsOn: 'browser'`. 72 nodes,
  none dynamic. A graph with no definition-v1 nodes is now refused by name
  rather than run through the other path.

  Nothing in the CLI reads the class registry any more, so
  `registerStandardNodes()` is gone from the runner and the bundled CLI no
  longer carries the class-based standard library.

### Added

- **`cascade.geo.FromRects`** and `rectsToGeometry`. `rects` was a declared core
  type with no consumers; it converts to geometry as one closed polygon per
  rect, with the tag preserved as a primitive string attribute. Raster rects
  need their frame height, and the node refuses rather than guessing it — an
  unflipped raster rect renders mirrored and plausible.
- **A `files` capability on the CLI host.** Declaring `files` previously got a
  node `undefined`, which pushed authors towards an undeclared `node:fs` import
  — the invisible version of the thing declarations exist to make visible.
  Reads resolve inside the project, writes are confined to `.cascade-cache/`.
- **Stage output reaches the operator.** A stage could log and nobody could read
  it: `stderr` was consulted only on failure and `stdout` only for its last
  line. `cascade run --verbose` now forwards both.
- **`--strict`** fails `validate` and `check` when a node names a module with no
  file, and the summary says how many were unresolved rather than reporting
  "passed" directly under the list.

### Fixed

- **Scrubbing no longer kills the cook it is waiting for.** The timeline marked
  time-dependent nodes dirty *before* its own already-cooking guard, so every
  scrubbed frame aborted the cook in flight and then deferred — a graph slower
  than the mouse never finished one. The coalescing that was already there is
  what makes leaving the running cook alone correct.
- **A cancelled cook is no longer logged as a failure.** The node's state was
  already right; only the console was lying, several times a second, which
  buries the real failure when one arrives.

## 0.6.0 — 2026-09-10

All three items from a user's first day with the npm package.

### Added

- **`cascade.math.*` — arithmetic as nodes.** `Binary` (add, subtract,
  multiply, divide, power, modulo, min, max, atan2), `Unary` (abs, negate,
  floor, ceil, round, sqrt, sign, sin, cos, tan, asin, acos, exp, log, radians,
  degrees, fract), `Clamp`, `Mix` and `Compare`.

  The maths already existed as expressions — every parameter field takes
  `sin($T)`, `clamp`, `lerp`, `fit`. So these are not a second way to compute
  but a second way to *place* a computation: an expression is private to one
  parameter, and a value you want to look at, reuse, or wire into three places
  has to be a node.

  Grouped with an operation to pick rather than one node per operation, which
  is Houdini's form and would be about twenty-five nodes. Inputs are `any` and
  every operation is component-wise with scalar broadcast, so multiplying a
  `vec2` by a scalar and adding two `vec3`s both work. There is no `Fit`:
  `cascade.core.Remap` already is one.

  Division and modulo by zero give zero rather than `Infinity`, and `sqrt` of a
  negative gives zero rather than `NaN` — a non-finite number flows into a
  position and the geometry silently vanishes, which is a blank frame with no
  error anywhere.

- **Connections can be made backwards.** A drag or click may begin on an
  unconnected input pin and end on an output; the endpoints are normalised
  before the connection is built, so variadic fan-in, the `Input` node a subnet
  auto-creates, and multi-select fan-in all behave identically in either
  direction. A *connected* input keeps the disconnect gesture.

### Fixed

- **The node search panel no longer closes when the search narrows to one
  result.** The pointer had not left it — the panel shrank away from underneath
  a stationary cursor, which fired `mouseleave` at the exact moment you were
  about to click the thing you searched for. Leave-to-close now applies only
  while the panel is being browsed by hover, not once you have typed.

## 0.5.2 — 2026-09-10

### Fixed

- **The load warm-up no longer reports false errors.** A node's ports are
  created by running its code, so on load a connection into a node that has
  never executed has no port to attach to, and Studio cooks the graph
  repeatedly until the wiring settles. Early passes reached nodes whose
  upstream edge had not bound, those nodes ran with `undefined` on that input
  and threw their own "nothing wired to my image input", and a later pass then
  succeeded — leaving a correct graph and a log full of errors that never
  cleared. Reported against the `volume-field` sketch by someone who had
  verified from the cache files that the render was in fact right.

  The scheduler now distinguishes an input that is *pending* from one that is
  *missing*: a node with an unbound inbound edge is held back as not-ready
  rather than cooked and failed. Once the warm-up stops making progress the
  graph says so, and an edge that still has not bound is treated as unbindable
  — so a genuinely unwired node errors as it always did, rather than silently
  never cooking.

## 0.5.1 — 2026-09-09

- Prepared the 0.5 browser-player release for npm, with updated README and
  cascade.field.io documentation covering web embeds, geometry, subnets,
  particles, Feedback, scenes, animation and bounded Dawn renders for agents.
- Clarified browser/server execution limits, current wireframe/point rendering,
  explicit asset packaging and same-origin player controls. The npm homepage
  now points to cascade.field.io.

## 0.5.0 — 2026-09-09

### Browser player

- `cascade build <graph> --out <new-directory>` exports definition-v1 graphs as
  static pages with a lightweight iframe embed API. Browser execution supports
  assets and WebGPU; server capabilities and dynamic modules are rejected at
  build time. No Studio server is required. See [Web player](doc/WEB_PLAYER.md).
- Each embed owns its runtime, IO bridge and generated assets. Playback and
  edits serialize, failed cooks pause playback, and disposal releases resources.
  Generated images have immutable paths and explicit retention limits.
- Browser image loading now decodes bridged assets correctly, including SVG
  bitmaps. Studio and the player share browser GPU acquisition.

### Runtime correctness and performance

- POP checkpoint caching enforces its 64-entry bound even for one simulation,
  copies mutable particle state at the boundary, and replays the trail window
  so warm and cold renders agree. Malformed field and trail data report errors.
- Nested Feedback runs children only in their owning loop, orders dependencies
  across container boundaries, publishes history consistently, and clears
  transient state after failures or cancellation.

### Documentation and verification

- Updated architecture, authoring and agent guides for geometry, simulations,
  scenes and static deployment. Added real-browser embed and packed-consumer
  checks alongside focused runtime and IO regressions.
- Retired archived Quill examples with a recoverable backup; removed incidental
  Quill examples from current guidance while retaining removed-node rejection tests.
- Streamlined shared player image decoding, MIME inference and cleanup error
  handling without changing the public player contract.
- Removed unused Studio component props and consolidated CLI execution-style
  checks. Empty/dynamic fallback and mixed-graph rejection remain unchanged.
- Deleted the unreachable WindowManager UI and its private window/tab components;
  Dockview remains Studio's sole layout host. Removed the commented-out Canvas
  sample initializer. The active Graph/Node compatibility engine is unchanged.

## 0.4.0 — 2026-09-09

### Documentation

- Updated current guides and generated project instructions for definition-v1
  animation, stored `props`, instance identity, vector metadata, and the shared
  GPU capability. Clarified host requirements, Studio's remaining runtime
  migration, export limitations, and the distinction between implemented
  workflows and future product directions.

### Animation

- The deterministic runtime resolves expressions and keyframe channels at an
  explicit frame through the shared parameter resolver. `cascade run --frames`
  can render fully definition-v1 graphs with compatible Node-host capabilities;
  mixed definition-v1/dynamic graphs remain unsupported by the CLI.

### Node authoring

- **A definition-v1 node knows its own id.** `context.nodeId` is the instance's id, which is what lets `cachePath(context.nodeId, '.png')` name a scratch file per instance rather than per module — `field-logo` runs one module three times at three sizes, and a literal path made them overwrite each other. An id is deliberately all a node gets: it names a namespace, not a position, so a v1 node stays a pure function of its own inputs.
- **A stored value left under `params` is now reported instead of lost.** The deterministic runtime reads `props` and nothing else, so a document converted to definition-v1 without moving its values reverted every one of them to its default and reported success. `preflight()` names them (`runtime/stray-params`), and `cascade check` prints them under their own heading. It is a warning, not an error — such a graph runs perfectly well on its defaults, which is exactly the problem.
- **One rule for what stops a run.** `PREFLIGHT_WARNING_CODES` lives in the runtime and is read by both the run path and the CLI's `classifyPreflight`, replacing a copy that existed only in the CLI. A duplicated preflight rule is what previously let `validate` and `check` pass graphs `run` then rejected.

### Authoring, continued

- **A prop can declare a default expression**, so a node arrives already moving — `sine-oscillator` and `ripple` shipped a static `0` once converted, where their dynamic versions baked in `$T`. It is a *default*: a document that saved a plain number keeps it and does not start animating on load. Applied once per prop, so a deleted expression is not reinstated when a retarget re-runs setup, and visible in the Inspector rather than a hidden fallback.

- **A vector prop can declare `min`, `max` and `step`.** All six vector types were typed `never` for those three fields, so the standing "one `vec2`, not two floats" convention silently cost the Inspector its clamp and its drag granularity every time it was followed. One range across all components; matrices stay excluded.
- **A module with no file is named, with the paths it was looked for.** `prepare()` synthesises a definition from the ports the document saved for any unresolvable module, which keeps legacy nodes loadable and also let a typo validate clean. A warning, because such a node can never run through the deterministic runtime anyway.
- **The stray-`params` warning covers inputs as well as props** — the case the conversions produce most, since a parameter another node drives must be an input.

### Interface

- **Port and wire colours resolve through per-theme tokens.** The palette was thirteen hex values chosen against a black canvas; in light mode gold sat at 1.3:1 against white. Also collapses `DATA_TYPE_COLORS`, which was a second palette with different values for the same families.
- **A parameter's label reaches its control.** `SelectInput` declared an `id` and never applied it, so every select-shaped parameter's `<label for>` pointed at no element.

### Build

- **The CLI build resolves `@cascade/runtime/params`.** `src/nodes/Node.ts` imports `resolvePropBinding` from it, the browser build resolved it through `vite.config.ts`, and the CLI build had no alias — so the CLI, which is what the sketches actually run, was the broken half.

### Camera

- **A camera is a core type, and it is Houdini's camera.** `camera` joins `CORE_TYPES`, `cascade.core.Camera` emits one, and every derivation — basis, view and projection matrices, horizontal and vertical angle — lives in `cascade/runtime/camera` so no renderer derives it twice. Following `/obj/cam` costs the two things the obvious design would have done instead: there is **no field of view** (`focal` and `aperture` in millimetres, angle derived — Houdini's 50 mm on 41.4214 mm is exactly 45°), and the orientation is **`translate` and `rotate`** rather than eye-and-target, looking down its own **-Z** with **+Y** up, with look-at layered on top as an override. `resolution` is on the camera because Houdini derives the vertical aperture from the frame shape; it is one `vec2i` rather than `resx`/`resy` because the vec rule is the more specific one. Matching a frame is therefore always one number, never two.
- `rotate.z` is a roll about the camera's own view direction. The first two rotation orders tried were indistinguishable from this one by every test in the suite — with `rotate.z` at zero all three agree exactly — so the test that separates them asserts that roll changes the up and leaves the view direction alone.

### Series

- **A series is a graph plus an ordered list of parameter sets** (`CascadeSeries`, `runSeries`), cooked once per set and addressed by **record id, never index**, because a filter change reorders a set and a judgement pinned to a position silently becomes a different picture. `CascadePreset` and `applyPreset` already were the parameter set and had no callers. There is no marked region: the affected subgraph is derived from the overrides, so nothing can be marked wrongly.
- A parameter set is **sparse**, so every instance cooks from a baseline captured before the first `applyPreset` — otherwise an instance that overrides nothing inherits the previous one's values, which is accidental feedback in a mechanism specified as having none, and it presents as a flaky renderer rather than as a bug. `first` reorders the work and never the results, so a gallery fills in as instances land without the list reshuffling under a selection.

### Capabilities

- **Studio can reach the shell.** The server has had an allowlist-gated `/api/shell` for a while and Studio never wired it as a node capability, so a definition declaring `capabilities: ['shell']` ran through `cascade run` and threw in the browser — a node marked `runsOn: 'portable'` that runs in one host is what `runsOn` exists to prevent. A `CascadeAbortSignal` is bridged to a DOM one rather than serialised; a 403 re-handshakes exactly once and then reports, naming the Allowed Commands editor rather than a status code.

### Correctness

- **A `vec3` prop stays a `vec3`.** `isColorValue` answers true for any three- or four-number array and the deserialise path had no `type === 'color'` guard, so every vector prop in every sketch was rewritten on load — `[0.55, 0.12, 1.95]` reached `execute` as a colour object, coerced and divided by 255. A guard existed one branch away and never ran, because a **project** module's definition arrives asynchronously and `node.parameters` is empty at load. Coercion is now decided by ambiguity: objects and strings still normalise, arrays only where the prop is already declared a colour.
- **An error in the log says what it is.** The Log panel `JSON.stringify`s any object and `Error.message` is non-enumerable, so a `TypeError` and a `GPUPipelineError` were equally invisible as `{}`.
- **Selecting a failing node no longer cooks it forever.** The Viewer's rAF pump is throttled to 100 ms and polls its watched node while dirty; an execute that throws never reaches `clean`, so it ran a full `scheduler.flush()` ten times a second, re-fetching inputs over the network, at 61 fps and never looking wrong. `Node.hasSettledFailure` is what the poll now skips — deliberately not folded into `isDirty`, because an explicit `requestOutput` still retries and that is the transient GPU and network case.
- **Renaming a node is a double click.** The name label sits in the middle of the node body and a single click opened the rename editor, so aiming at a node to select it renamed it instead, in memory only and discarded on reload.
- **A proxied Studio can save.** `https` origins are accepted and default ports matched, so a reverse-proxied or Tailscale-served Studio can POST — which is also what unblocks WebGPU, the clipboard and the microphone, all of which need a secure context.

### Headless GPU

- Optional pinned Dawn (`webgpu@0.6.0`) in the CLI, loaded only for GPU execution.
  Browser and Node hosts reuse shared device/cache lifecycle; portable and server
  definitions may declare `gpu`. Browser-only nodes remain browser-only.
- Explicit `cascade/gpu` RGBA8 texture readback, with padded-row removal and
  cancellation cleanup. Graph texture transport remains outside this stage.
- `run --frames ... --json` returns an image manifest and adapter metadata;
  `--timeout <ms>` runs a supervised render process for agent/test callers.
  Dedicated opt-in hardware and packed-package gates exercise real GPU output.
- Documented the decision, local/unreleased status, CLI manifest contract,
  verification evidence and platform limits in [Headless GPU](doc/HEADLESS_GPU.md).

## 0.3.1

### Fixed

- **A stored value equal to its default is no longer dropped on save.** A prop declaring a default expression would start animating on reload if you set it *back* to its default: the save filters out any parameter matching its default, so nothing was written and the expression re-applied to a number you had chosen. Shipped in 0.3.0. Diagnosed and fixed by Marcus's Codex session.

  The lesson is in how it survived three tests. Every proof of "a stored value beats the default expression" used a value obviously *different* from the default — `7` against `2`, `7` against `0`, `0.4` against `0` — because a distant value reads as the stronger test. Only *equal to the default* fails, and the boundary was the case nobody tried. The regression test now saves and reloads, because the fault is in what gets written rather than in what gets read.

- **A browser-only node is refused on the run path again.** A change earlier the same day made the static checker's downgrades apply to execution too, so `cascade run` executed a browser node headlessly and failed on an undefined capability instead of reporting that it needs a browser. The run gate is now separate from static classification: only a stranded `params` value is tolerated.

- **`cascade run` reports stranded `params` values.** Previously only `cascade check` did, so a run went onto the defaults in silence.

### Added

- **A `gpu` capability, stage one of WebGPU support.** One `GPUDevice` per page, shared by every node that declares the capability, with somewhere to keep a compiled pipeline between cooks. No `texture` port yet, so nodes still exchange images and the rendered picture is unchanged — what it removes is each node holding its own device, which is what made two GPU nodes unable to share anything. Design: `PLAN webgpu` in the vault.

## 0.3.0

Two features carry the minor bump: an **animation system** and an **agent console**. Everything else is either a consequence of those or a fault they exposed.

### Animation

- **A timeline panel** with transport, a playhead, scrubbing and a dope sheet.
- **Keyframe channels** on parameters — a third binding beside the raw value and the expression, resolved in one place (`Node.evalParm`: channel, then expression, then value). Constant, linear and smooth interpolation.
- **Houdini's gestures**, because they are the ones people already have in their hands: alt-click a parameter to set a key, ctrl-click to delete one, right-click to open its channel.
- **Expressions on parameters**, evaluated by the neutral runtime so a headless cook resolves them with the same code Studio does. `$F`, `$FF`, `$T` (zero on frame 1, as in Houdini), `$FPS`, `ch()`, `chs()`, `chv()`, plus the maths library exposed bare — `sin(...)`, not `Math.sin(...)`. Angles are radians.
- **Offline rendering.** `cascade run` renders a graph cold, `--frames 1-100` writes a sequence, and image nodes rasterise through Skia (`@napi-rs/canvas`, an optional dependency) rather than a browser. Measured against Studio's own render of the same node at a maximum channel difference of 1.

### The agent console

- **A coding agent per sketch**, running in the project directory, with a document watcher so the graph picks up what it rewrites without a reload.
- **It reconnects rather than stranding.** A run belongs to the server, not to the HTTP request, so closing the browser detaches a reader and nothing else. Reopening replays the buffered transcript from a sequence number and rejoins the live stream.
- Only commands in the project's own `cascade.json` allowlist are launched, and the document is saved before the prompt is handed over.

### Authoring

- **A right-click menu on nodes**, a **Definition panel** naming where a node comes from, and the Inspector's parameter list becoming *Parameters*.
- **Retargeting a node keeps the parameters someone tuned.**
- **Extract and embed**, both ways: lift a node out of the graph into a file, or pull an external node in to make local edits. Relative imports are rewritten with the module so neither direction breaks.
- **A generated node reference**, so the built-in library documents itself.
- Dynamic nodes are no longer called "legacy". Statically inspectable ES modules are the preferred style, and definition-v1 nodes are classified by their definition rather than only by their exports.
- **Parameters and props are one store.** They were two, which is why expressions and keyframes were unreachable from the `param()` declaration every sketch actually uses.

### Portability

- Image nodes ask the host for a drawing surface instead of reaching for `document`, so the same node renders in the browser and headless. `runsOn` defaults to `portable` for an undeclared module rather than `browser`.
- **`cascade run` executes the standard node library.** It never registered the class-based nodes, so every `cascade.image.*` threw `Unknown Cascade node type` and a graph built in Studio would not render headlessly. The registration lived beside Vite `?raw` imports, which do not resolve under Node.
- **`cascade.geo.SvgExport` can write from the CLI.** It declares the `assets` capability, which only the browser supplied — so `validate` and `check` both passed on a graph that then refused to run. The Node host provides it through the existing `cascade/io` policy, so writes stay confined to `.cascade-cache/`.

- **`validate` and `check` run against the host that would run the graph.** They used to construct a *different* host from `run` — the runner installed `shell` and `assets`, the static commands installed nothing and never called the runtime's preflight — so both printed "passed" on a graph that then refused to run. The static path now runs the same code `run` throws from, and reads what the host provides rather than keeping its own list. An unsatisfiable capability is an error; a node declaring `runsOn: 'browser'` is a warning, because it asserts nothing about the CLI.

### Packaging

- **Published as `@field/cascade`, under MIT.** Scaffolded projects alias it, so `cascade` in a project's imports is this package and not the unrelated `cascade` on npm.
- An installed copy compiles `cascade/shell`; the Studio's browser dependencies are no longer runtime dependencies.
- Types ship for `cascade/io` and `cascade/net`.

### Interface

- Slimmer panel tabs, and a control to fold a group down to a hairline.
- `View > Focus <panel>` opens a panel that is not there rather than doing nothing, on ⌘1 through ⌘7.
- Node names and parameter names are drag sources carrying their address, so a path can be dragged into the agent console instead of typed.
- Text zoom in the agent console on the standard keys, scoped to the panel under the pointer.

### Fixes worth naming

Each of these was silent — nothing errored, and the interface looked correct.

- **Studio never handed the graph to the engine context**, so `markTimeDependentDirty()` marked nothing and scrubbing the timeline recooked nothing at all. `ch()` paths could never have resolved either.
- **Every geometry fingerprinted to the constant string `"object:x:"`**, because the fingerprint read `width`/`height`/`size` and a `Geometry` has none of them. The viewer's first raster stayed on screen for the session, so parameter changes appeared to do nothing on any geometry node.
- **A browser reload sent SIGTERM to the running agent**, mid-edit, every time.
- **`graph.execute()` was not always a full render**: a node that never cooked was still marked clean, because it "ran" during port discovery with empty inputs. A cold `cascade run` could silently drop its terminal node.
- **An image drawn without `await image.decode()`** reports the right dimensions and paints nothing.
- An expression badge that never recomputed, so `$T * 0.5` read `0` at every frame.

## 0.2.22 and earlier

Not recorded. This file starts at 0.3.0.
