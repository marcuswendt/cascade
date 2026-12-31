# CLI reference: editing graphs

Everything an agent needs to build or change a `.cascade` graph without hand-editing JSON. Each command is one graph concept (node, wire, parameter, subnet), checks the edit with the same code as `cascade check`, and writes the file atomically. Running, rendering, exporting and locks are listed under [The other commands](#the-other-commands); see also `cascade --help`, `doc/EDITOR_EXPORT.md` and `doc/WEB_PLAYER.md`.

## The guarantees

- **Minimal diffs.** Only the keys an edit is about change. Node ids are stable, untouched nodes keep their place, a new key goes where Studio would write it, and the file keeps its own formatting: Studio's compact arrays, or plain `json.dump` indentation with `1.0` and `—` left as they were. An edit followed by its inverse leaves the file byte-identical (`tests/graph-edit.test.ts`).
- **Tidy placement.** A new node waits in a lane beside the graph until it is wired; the first `connect` moves it one step along the existing flow from its neighbour, beside anything already there. Studio flows top to bottom, and a graph laid out some other way (cloud-plots' diagonal stages) is followed instead. `--no-layout` leaves positions alone; `--at x,y` places a node exactly.
- **Closed subnets.** No wire crosses a subnet boundary directly. Connecting across one, moving nodes in or out, or grouping nodes routes the wire through the subnet's `Input` and `Output` nodes, named after what they carry (`motif-out-geometry`), reusing one that already carries the same value and removing one that is no longer used.
- **Refused, not broken.** An edit that would make `cascade check` fail (a cycle, a wrong type, a misspelt parameter, a value of the wrong type) is refused and nothing is written. A graph that already failed can still be repaired one edit at a time: only new failures count. A file that changed on disk while the edit ran (Studio saved, another agent wrote) is not overwritten: the command fails, writes nothing and asks to be run again. `publish`, `freeze` and `check --fix` follow the same rule, and so does Studio, which asks which version to keep.

## Commands

| Command | What it does |
| --- | --- |
| `cascade graph create <graph> [--name <title>]` | A new empty graph. Never overwrites. |
| `cascade graph read <graph> [--in <subnet>]` | Nodes with stored parameters, subnets with their ports, wires as `a.out -> b.in`. |
| `cascade graph layout <graph> [--in <subnet>] [--pin <id>[,<id>]]...` | Re-lay the graph so a person can read it: top-down, fewest crossed wires, nothing behind a node, aligned rows and columns. Every subnet level, or with `--in` that subnet and those inside it. Changes positions and frame sizes only, and a level moves only when it then scores better, so a clean graph stays as it is. Pinned nodes and annotations never move; three or more unlinked nodes on one row stay on one row. Prints the [layout score](#the-layout-score) before and after. |
| `cascade graph list [dir]` | Every `.cascade` under a directory, with node and wire counts. Skips `renders/`, `out/`, `dist/` and `node_modules/` below it. |
| `cascade node add <graph> <type> [--name <id>] [--in <subnet>] [--set k=v]... [--at x,y] [--comment <text>]` | Add a node. `<type>` is a module id or a short name: `Circle` is `cascade.geo.Circle`, `InkVocabulary` is `project.InkVocabulary`. The id defaults to the type in kebab case (`copy-to-points`, then `copy-to-points-2`). |
| `cascade node rm <graph> <node> [--recursive]` | Remove a node and its wires. A subnet with children needs `--recursive`. |
| `cascade node move <graph> <node>... [--to <subnet\|root>] [--at x,y]` | Move existing nodes without remove and re-add: into a subnet or out to the top level (rewired at each boundary), and/or to a canvas position (the first node lands at `x,y`, the rest keep their offsets). Parameters, comments and wires stay. Alias `node mv`. |
| `cascade node color <graph> <node>... --color <hex\|none>` | Tint nodes in Studio, or take the tint off. It never changes a cook. |
| `cascade node caption <graph> <node>... --side <below\|right>` | Where Studio draws a node's comment: under the node (the default) or right of its output dots, clear of a wire going down. A node without outputs, or showing its preview, keeps it below. It never changes a cook. |
| `cascade annotation add <graph> <text\|sticky\|frame> [text] [--color <hex\|none>] [--font-size <px>] [--size <w>[x<h>]] [--at x,y] [--around <node>[,<node>]]... [--name <id>] [--in <subnet>]` | Draw text, a sticky note, or a frame behind nodes. `--color` is the ink of a text, the paper of a sticky, and the border, fill and title of a frame. A frame takes `--around` (sized to fit those nodes) or both `--at` and `--size`; without `--at`, text and stickies go above the graph. |
| `cascade annotation set <graph> <annotation> [text] [same options]` | Change only what is given; `--around` replaces the nodes of a frame and fits it again. `--at` moves the frame alone, not its nodes. |
| `cascade annotation rm <graph> <annotation>` | Remove an annotation; the nodes in a frame stay. Alias `annotation remove`. |
| `cascade connect <graph> <node.output> <node.input> [--no-layout]` | Wire two ports. A port can be left off when the node has one on that side. An input that was fed is rewired, and the old wire is reported. |
| `cascade disconnect <graph> <node.output> <node.input>` | Remove that wire. With one argument, `<node.input>` removes whatever feeds it, `<node.output>` everything it feeds. |
| `cascade set <graph> <node.param> <value>` | Store a value, read by the parameter's declared type: `0.5`, `true`, `640,480`, `#f4f1ea`, `"300"`. A value equal to the default is not stored. |
| `cascade set <graph> <node.param> --expr '<e>'` / `--clear-expr` | Bind or remove an expression (`$T * 0.1`). Props only. |
| `cascade set <graph> <node.param> --key 0=1 --key 120=1.4 [--interp linear]` / `--remove-key 120` | Set or remove keyframes on the prop's channel. Interpolation is `constant`, `linear` or `smooth` (the default). |
| `cascade set <graph> <node.param> --unset` | Forget the stored value and its bindings. |
| `cascade subnet create <graph> <node>... [--name <id>] [--label <text>]` | Group sibling nodes. The subnet takes the place of the first of them in the flow. |
| `cascade subnet move <graph> <node>... --to <subnet\|root>` | Move sibling nodes into a subnet or out to the top level, rewiring at each boundary. |
| `cascade subnet dissolve <graph> <subnet>` | Lift the nodes back out and remove the subnet. The inverse of `create`. |
| `cascade edit <graph> <operations.json \| ->` | A batch, all or nothing. Each operation is the JSON below. |
| `cascade edit <graph> [operations.json \| -] --look <id>[,<id>]` | The same batch, then cook only those nodes and write their images on one labelled JPEG of at most 40 KB (`.cascade/looks/<graph>.jpg`). Prints at most 5 lines. Without operations it only cooks and looks. |

Every edit takes `--dry-run` (check, write nothing) and `--json`.

## The layout score

`cascade check` ends with how cleanly the graph reads: `Layout: clean`, or `Layout: cost 13: 2 wire crossings, 1 node just off a row or column`. It never fails the check. With `--json`, `data.layout` holds the cost, each count, and for every level that is not clean up to 8 examples of each kind (`a->c x b->d`); `data.output` holds the printed lines. A level with more than 4,000 nodes, annotations and wires is not scored: `Layout: not scored, too big: the top level`, and `data.layout.unscored` lists it (`null` is the top level).

| Count | Cost each | What it is |
| --- | --- | --- |
| `overlaps` | 12 | Boxes on boxes, or on a frame they do not belong to |
| `upward` | 8 | Wires whose end is not below their start |
| `crossings` | 6 | Wires that cross |
| `behindBox` | 6 | Wires behind a node, name or note they do not connect |
| `captionHits` | 4 | Wires over another node's caption |
| `misaligned` | 1 | Nodes 1 to 24 px off a row or column others keep |

`ownCaptionHits` (a wire over its own source's caption) is counted and costs nothing: a wire always leaves through a caption under its dot. `cascade node caption <graph> <node> --side right` moves the caption out of the way. Node sizes are estimated, since a file has none.

An edit that raises the cost by 4 or more is saved with a warning that names what got worse. Nothing is re-laid unasked: run `cascade graph layout`, or end a `cascade edit` batch with `{ "op": "layout" }`.

## The other commands

Running, sharing, locks and Studio. `cascade --help` has their options; `cascade render --help` and `cascade lock --help` have their own.

| Command | What it does |
| --- | --- |
| `cascade [project-directory \| graph-file]` | Open Studio on a project or graph. |
| `cascade new <name>` | Create a Cascade project. |
| `cascade node <Name> [project-directory] [--why "<line>"]` | Create a deterministic custom node. Prints up to three closest existing nodes; `--why` keeps one line in the definition on why they don't do. |
| `cascade projects [directory]` | Show or set the default projects directory. |
| `cascade serve start\|stop\|restart\|status\|logs\|install` | Run Studio as a managed background service. |
| `cascade run <graph-file> [options]` | Cook a graph headlessly; `--frames` renders a sequence. |
| `cascade render <graph-file>` | Render an animation across worker processes, then a preview video. |
| `cascade validate <graph-file>` | Validate a graph file without executing. |
| `cascade check <graph-file>` | Statically check node definitions, types and graph structure, and score the layout (below). |
| `cascade inspect <graph-file>` | Every node with its classification and full definition. |
| `cascade params <graph-file> [--json]` | A graph's parameters as data, without cooking: the editor-published parameters with their current values, then each top-level node in chain order (source to output) with its stored props (long values cut at 120 characters, at most 200 nodes). What Cairn draws beside a render. |
| `cascade open <graph-file> [--node <id>] [--frame <n>] [--lock <id>] [--no-open] [--json]` | Start the managed Studio (`cascade serve`) for the graph's folder if it is not running, then open it on that graph. Studio reads `/?graph=<file>` at startup, a file the project lists; anything else falls back to the project default. `--node` (an id, or a subnet path like `/sub/blur1`) and `--frame` add `&node=` and `&frame=`: once the graph has loaded and cooked, Studio selects that node, centres the canvas on it, shows it in the viewer and seeks the timeline; an unknown node or an out-of-range frame is ignored with a console warning. `--lock <id>` reads `locks/<id>.json` (it must come from this graph), uses its node unless `--node` is given, and adds `&lock=`; Studio only carries it. A graph inside a brand derivative adds `&derivative=<id>`, which opens it in that derivative's mode. `--json` gives `{ graph, project, url, started, opened }`; `--no-open` skips launching the browser (the MCP `open` tool always does). |
| `cascade parity <graph-file>` | Cook headless twice and through Studio's path; report per-node differences. Exits 1 when an output differs or is missing on one side, or a cook fails, also with `--json`. |
| `cascade build <graph-file> --out <new-directory>` | A standalone browser player ([WEB_PLAYER.md](WEB_PLAYER.md)). |
| `cascade export <graph-file> (--plan \| --out <dir>)` | The graph's published editor as a static site ([EDITOR_EXPORT.md](EDITOR_EXPORT.md)). |
| `cascade share <graph-file \| site-directory> [--name <slug>] [--scope <team>] [--protected]` | One link for the team: export the editor (or take a static directory with an `index.html`), deploy it to the Vercel project `cascade-<slug>` (team `field-io`), print the production URL (`data.url` with `--json`) and record it in the project's `shares.json`. Public unless `--protected` ([EDITOR_EXPORT.md](EDITOR_EXPORT.md#share-as-a-link)). |
| `cascade publish <graph-file> <node>.<prop>` | Publish a node prop as an editor parameter. |
| `cascade freeze <graph-file> <node> --fields <a,b>` | Snapshot chosen fields of a live data source for export. |
| `cascade scene <graph-file> <scene.json> --out <new-graph-file>` | Apply a scene file to a copy of the graph. |
| `cascade mcp [project-directory]` | Serve these commands as MCP tools over stdio ([MCP.md](MCP.md)). |
| `cascade lock <graph-file> <node> --name <name>` | Record a render (graph, params, seeds, inputs, code) in `locks/<id>.json`. |
| `cascade lock verify [<lock-id>...]` | Replay locks and report which still match. |
| `cascade replay <lock-id>` | Re-render a lock from its stored code and compare fingerprints. |
| `cascade return <lock-id> --asset <cairn asset id> [--prompt <text>] [--live]` | Replay the lock, then run `cairn assets version <asset> --file <render> --graph <graph file> --lock <lock id>`: the render becomes the Cairn piece's next version. A replay that differs from the lock still returns, flagged `replay: "mismatch"`. |
| `cascade locks` | List the project's locks. |
| `cascade cache ls <graph-file> [<node>]` | List the caches beside a graph, `<graph>.cache/<node>/<key>/`: engine, size, date, cost, parent entries. Each entry has a `manifest.json` (format `cascade.cache`). |
| `cascade cache clear <graph-file> [<node>] [--key <key>] [--tree] [--force]` | Clear them. Paid (protected) entries stay unless `--force`; `--tree` also clears entries built from the cleared ones. |
| `cascade ladder <graph-file> <node> --name <name> --vary <node.prop>=<a,b,c> \| --seeds <a,b,c> [--cairn <vault dir> [--vault <dir>]]` | Cook 3 to 5 variants (values zipped across params, or graph seeds) from the stored code; write `ladders/<id>/<n>.png`, a labelled contact sheet `ladders/<id>/sheet.png` and the record `ladders/<id>.json` (per variant: graph, params, seed, inputs, fingerprint; the code and git commit once). `--cairn` copies each variant to `<dir>/<id>-<nn>.png` and prints a `cairn:choice` card (`--json`: `data.cairnChoice`) to post in the Cairn chat; see [Picking on the phone](#picking-a-ladder-variant-in-cairn). |
| `cascade sweep <graph-file> <node>.<prop>=<a,b,c> [<node>.<prop>=<a,b>]... [--node <id>] [--out <dir>] [--frame N] [--final] [--size px] [--cell px] [--columns N] [--max N]` | Cook the cartesian product of prop values without editing the graph (in-memory overrides). Writes `sheet.png` (each cell labelled with its values), one image per cell and `manifest.json` (absolute paths, per cell size, mean brightness, box of non-background, cook ms; `timings.startupMs`). Preview size by default (`--size`, 512 px long edge); `--final` for full size. A single value fixes a cost prop for every cell. Cap 64 cells unless `--max`. |
| `cascade look <graph-file> [--out <png>] [--frame N] [--cell px] [--columns N] [--max N]` | Cook once and write one review sheet of every image output, labelled by node id (default `.cascade/looks/<graph>.png`); prints each node's file, size, mean brightness and non-background box. |
| `cascade piece <piece.ts> [v1] [--detail x,y]` | Last resort, for very specific drawing code that existing nodes cannot make ([the order](PROJECT_AUTHORING.md#add-a-custom-node)). The whole piece in one file: `export const settings = { form: { size: 0.3 } }` and `export async function draw({ g, w, h, s, t })`. Writes the project node (`nodes/Piece/`, types and groups worked out from the settings) and `piece.cascade` beside the file, cooks, and writes one JPEG of at most 40 KB with a 1:1 detail crop (`.cascade/looks/piece.jpg`). With a version name it also writes `out/v1.png`, or `out/v1.mp4` when the file exports `film = { seconds, fps }`; film frames stay in `.cascade-cache/`. Values set in the graph win over the file. The first run prints up to three closest existing nodes; `export const why = '...'` keeps one line in the definition on why they don't do. |
| `cascade pick <ladder-id> <n> [--name <lock name>]` | At approval, write `locks/<id>.json` for variant `n` from the ladder's record, without cooking again; `cascade replay` reproduces that image pixel for pixel. |
| `cascade help node [<type>] [--category <c>] [--search "<words>"] [--all] [--project <dir>]` | A node type's description, category, tags, inputs, props and outputs (type, default, range, description), where it runs and its capabilities, read from the installed package or the project's `nodes/`; without a type, the node list. `--category` keeps one category (load, adjust, mask, composite, layout, type, generate, upscale, export, video, analysis, data, project); `--search` takes a plain request ("scatter dots over a surface") and lists the nodes close to it, best first, at most 10 rows printed; no rows means nothing is close; nodes whose `category` is `project` are hidden unless `--all` or `--category project`. A filtered list also names matching Cascade Commons nodes the project has not added (`data.commons` with `--json`), and how to add them. No repository checkout needed. |
| `cascade doctor [project-directory] [--fix]` | What a headless run here will find: the declared Python environment, the stage interpreter, ffmpeg, the canvas. `--fix` builds the environment. See [Python for stages](#python-for-stages-cascadejson-python). |

Every verb is one row in `src/cli/verbs.ts`: its usage and summary for `--help`, the handler that runs it, how it treats `--json`, and the MCP tools that call it. A new verb is a row there, its handler, and its line here (`tests/cli-verbs.test.ts` checks both this page and [MCP.md](MCP.md)).

## `--json`, on every command

Every command, not only the editing ones, prints one envelope on stdout and nothing else:

```json
{ "ok": true, "data": { "file": "/…/index.cascade", "changed": true, "results": [
  { "op": "set", "node": "render", "param": "strokeWidth", "field": "props", "before": 2, "after": 3 } ] },
  "warnings": [] }
{ "ok": false, "error": { "message": "render has no parameter \"strokewidth\"; props: size, filename, …" }, "warnings": [] }
```

`data` is the command's structured result where it has one (the editing commands, `inspect`, `run`, `parity`), and `{ "output": [lines] }` for a command that only prints. What a command warns becomes `warnings`. The exit code is 0 for `ok` and 1 otherwise. `run --json` puts its manifest in `data`: the status, the seed, the path of the run trace in `.cascade/runs/`, the frames and files with `--frames`, and `stages`, one entry per Python stage call with its node, key and cache state (`hit`, `miss`, `off` and why). `parity --json` puts its report in `data`. When an output differs or is missing on one side, or a cook fails, `data.ok` and `ok` are false, `data` is still there beside `error`, and the exit code is 1; see [Seeds and parity](PROJECT_AUTHORING.md#seeds-and-parity).

## Operations, for `cascade edit` and the MCP server

```json
[
  { "op": "node.add", "module": "Circle", "id": "dot", "in": "motif", "set": { "radius": [0.2, 0.2] } },
  { "op": "connect", "from": "dot.geometry", "to": "copy.source" },
  { "op": "disconnect", "from": "a.out", "to": "b.in" },
  { "op": "set", "target": "render.opacity", "keys": [{ "frame": 0, "value": 0 }, { "frame": 48, "value": 1 }], "interpolation": "linear" },
  { "op": "set", "target": "render.strokeWidth", "expression": "1 + $T * 0.1" },
  { "op": "node.remove", "id": "old", "recursive": false },
  { "op": "subnet.create", "nodes": ["a", "b"], "label": "Motif" },
  { "op": "node.move", "nodes": ["c"], "to": "root", "position": { "x": 400, "y": 120 } },
  { "op": "subnet.move", "nodes": ["c"], "to": "root" },
  { "op": "subnet.dissolve", "id": "motif" },
  { "op": "layout", "in": "motif", "pinned": ["a"] }
]
```

Values in operations are JSON values, used as given and checked against the declared type.

## The TypeScript API

The CLI and the MCP server are thin layers over one API, so a script can use it directly:

```ts
import { GraphFile } from './src/cli/graphFile.js';

const graph = await GraphFile.open('index.cascade');
await graph.apply({ op: 'node.add', module: 'Circle', id: 'dot' });
await graph.apply({ op: 'connect', from: 'dot.geometry', to: 'render.scene' });
const { results, warnings } = await graph.save();
```

The editor itself (`GraphEditor`, `readGraph`, the operation types) is environment-neutral and exported from `@field/cascade/runtime`: it edits a parsed document in memory and asks a callback for node definitions, so a browser host can use the same code.

## A graph built from nothing

```sh
cascade graph create index.cascade --name "Built from the CLI"
cascade node add index.cascade Circle --set radius=0.18,0.18 --set divisions=6
cascade node add index.cascade Rectangle --set size=2,2
cascade node add index.cascade CopyToPoints
cascade connect index.cascade circle copy-to-points.source
cascade connect index.cascade rectangle copy-to-points.target
cascade subnet create index.cascade circle rectangle copy-to-points --label Motif
cascade node add index.cascade Transform --set rotate=0.4
cascade connect index.cascade copy-to-points transform.geometry     # routed out through motif-out-geometry
cascade node add index.cascade Camera
cascade node add index.cascade Render --set size=800,800 --set strokeWidth=3 --set 'background=#f4f1ea'
cascade connect index.cascade transform render.scene
cascade connect index.cascade camera render.camera
cascade set index.cascade render.opacity --key 1=0.25 --key 48=1 --interp linear
cascade check index.cascade && cascade run index.cascade --frames 1 --json
```

Opened in Studio, the top level reads `motif → transform → render`, with the camera beside `transform`, and `motif` holds the circle and rectangle side by side above `copy-to-points` and its output.

## Outputs as files (`run --out`)

`cascade run <graph> --out <dir>` copies each image output to `<dir>/<node>.<ext>`, or `<dir>/<node>.<port>.<ext>` for a node with more than one image output. With `--frames` the same names carry the frame: `<node>[.<port>].<frame>.<ext>`. Which outputs: every image output nothing downstream consumes (a `cascade.core.Null` passing an image counts), or those of `--node`; `--out-node <id>` (repeatable) adds a mid-graph node's. `--out` may be project-relative or absolute; `files` in the result is spelled the same way. `run --json` lists every image output as `data.images: [{ node, port, source, file? }]`, with or without `--out`. The MCP `cook` and `render` tools take `out` and `outNodes`.

## Outputs as data (`run --json`)

`cascade run <graph> --json` puts what each node produced in `data.outputs`: `{ "<node>": { "<port>": value } }`, only nodes that produced something (`--node` limits it to those nodes). Scalars, strings, arrays and objects (a Measure, a Diff, an analyst's report) come through whole, so read them there instead of opening `<graph>.cache/<node>/<key>/value.json`. What would swamp the answer is replaced by a marker that says what it was: pixel and byte buffers are `{ "$bytes": n }`, other typed arrays `{ "$array": "Float32Array", "length": n }`, an image is its file (the asset's `path`), and a value over 64 KB of JSON, a string over 20,000 characters or an array over 1,000 entries is `{ "$truncated": true, ... }` (with `length` or `bytes`, and a short `head`). Circular references are `"[circular]"`; nothing here makes the run fail. `run --frames --json` does not list outputs yet; use the frame manifest.

`data.notices` lists what nodes said of their results with `context.warn`: `[{ "node": "render", "message": "The scene's lights ..." }]`, each once, also with `--frames` and from cached results. It is empty when nothing was said. The same lines are in `warnings` as `<node>: <message>`. `render --json` has them only in `warnings`.

## Stopped sequences and films (`run --frames`, `render`)

A sequence is marked while it is unfinished: `<out>/<node>.partial` is written before its first frame and removed when a run covering its range completes. A run that is stopped or fails leaves it, so a folder of new and old frames is not mistaken for a finished one; render the range again to clear it. It holds the range (`{"start":1,"end":240,"step":1}`), and a later run of only part of that range keeps it. A node that lists a folder by pattern (`shots/*`) does not see it. Frames an Export Batch node writes itself are not marked.

A film (`run --frames … --mp4`, and the videos `render` makes) is encoded to a hidden temporary file beside the target and takes its place only when the encode finishes, so a stopped or failed encode leaves the previous film as it was. A frame that is missing, empty or does not decode is refused by number instead of shortening the film. A process killed outright (`SIGKILL`, a power cut) can leave the temporary file, `.<film>.<pid>.partial.<ext>`; it is safe to delete.

## Preflight (`check` and the start of `run`)

`cascade check` and `cascade run` read the graph and the node definitions and report what cannot work before anything cooks, so a missing file costs milliseconds, not the 25 seconds of nodes upstream of it. Errors stop the run, with one message listing all of them (nothing was cooked); warnings are printed and the run goes on.

| Code | Severity | Meaning |
| --- | --- | --- |
| `file-missing` | error | A file prop (`file: true` in the node's definition) names a file that does not exist. URLs, expression-bound props and `.cascade-cache/` paths are skipped. |
| `file-outside` | error | A relative path leaves the project. Copy the file in, or list its folder under `reads` in `cascade.json`. |
| `file-absolute` | warning | An absolute path that exists. It runs here (headless reads take absolute paths as they are; writes stay in the cache folder), but Studio refuses it and the graph breaks on another machine. |
| `webgl2` | error | A node whose definition has `requires: ["webgl2"]` in a headless run, which has no WebGL2 context. Cook it in Studio. |
| `missing-key` | error | A node whose definition lists `keys` (alternatives are written `A\|B`), or a `cascade.gen.Model` switched on with a real provider, has no key in the environment, the project `.env` or the shared store (`$CASCADE_SHARED_ENV`, else `~/Documents/Cascade/commons/.env`). Only names are printed, never values. |
| `python-env` | error | The project has a project node and `cascade.json` declares a Python environment that is missing or stale. `cascade doctor --fix` builds it. |
| `out-of-range` | warning | A number outside the `min`/`max` a prop declares. Those are Inspector slider hints, not enforced by the runtime, so the graph still runs. |

Unknown flags are refused too: `cascade run`, `validate`, `check` and `inspect` name the nearest valid flag (`--no-chache`: did you mean `--no-cache`) instead of ignoring it, and a node type that does not exist, or a package a project node imports that is not installed (`cascade` and `@field/cascade-kit` are installed per project: run `npm install` there), gets a sentence that names the fix.

When a project node's `index.ts` is gone from disk but git still has it (deleted and not committed, or deleted in a commit), the `project/module-not-found` warning, or the `node/missing-version` error for a pin, ends with the command that brings it back, such as `git -C /path/to/project/nodes restore --source=1a2b3c4 -- Dial`. A node whose whole folder is gone comes back with its other files. Cascade never runs the command; without a repository, or for a file that was never committed, the message is as before. Files a node imports are not checked.

## The two stores and `--no-cache`

`--no-cache` (MCP `noCache`) skips the per-node result cache `<graph>.cache`: every node cooks, nothing is read or written there. That includes `cascade.core.Cache` nodes, read-only ones too: they cook their input and pass it on. `render --final`, `render --prores` and `sweep --final` always work this way, because files a node opens by path in its code are not in a cache key yet. It leaves the `.cascade-cache/` stage store on: intermediates between nodes, downloaded and generated media, and paid results are still written there, because a run needs its own intermediates and a paid result must never be thrown away. It does not reach a cache a node keeps for itself: the commons `upres` node reads its engine master from `<graph>.cache/<node>/` (and imports an older one from `renders/still-cache`) whatever `--no-cache` says, so "cold" is not cold for upres. That is by design: forcing it would mean `cacheMode=rebuild`, which makes a paid engine (Magnific, Topaz) buy the result again. To redo a free engine, pass `cacheMode=rebuild` on the node (`cascade sweep <graph> <node>.cacheMode=rebuild --node <node>`). It does not reach the Python stage cache either (`.cascade/cache/stages/`, see PROJECT_AUTHORING "The stage cache default"): a stage call whose code and input files are unchanged is still a hit; set `CASCADE_STAGE_CACHE=off` to run the Python again. There is no `--cold`; to start from nothing, run `cascade cache clear` and delete `.cascade-cache/` (paid results included) by hand.

## GPU runs (`run --gpu-runs`)

`cascade run <graph> --gpu-runs` (the MCP `cook` and `render` tools take `gpuRuns`; it sets `CASCADE_GPU_RUNS=1`, as `--no-cache` sets `CASCADE_NO_CACHE`) cooks a chain of consecutive `cascade.image.Levels`, `Invert`, `Curves`, `Blur` and `Composite` nodes as one run on the Dawn device: one upload of the head and of each Composite layer, ping-pong textures, one readback. Opt-in; libvips stays the default and the reference, and every step the GPU cannot take (a different size, a non-opaque base for Blur and Composite, no adapter) cooks on libvips with a warning that says why. Nodes named by `--node` and `--out-node` are never fused away. Levels, Invert and Curves are byte-exact; Blur and Composite are within 2 per byte of libvips. See [HEADLESS_GPU.md](HEADLESS_GPU.md).

## Picking a ladder variant in Cairn

Marcus picks on his phone, in the Cairn web chat, by tapping a picture; the tap locks it. The loop for an agent:

1. `cascade ladder <graph> <node> --name <name> --seeds 1,2,3 --cairn <vault>/<space>/_attachments/ladders/<id> --json` (`<id>` is the name lower-cased with dashes). Each variant is copied to `<dir>/<id>-<nn>.png`, and `data.cairnChoice` is the card. At most 8 variants.
2. Post `data.cairnChoice` in the reply exactly as returned:

   ````text
   ```cairn:choice
   {"prompt":"Dial: which one? (ladder dial, index.cascade render)","options":[{"label":"seed 1","value":"pick:dial:1","image":"Work/Projects/Cascade/_attachments/ladders/dial/dial-01.png"}, …]}
   ```
   ````

   `label` says what the variant changed (`seed 1`, `hue=0.3`); `image` is relative to the vault, the nearest `.obsidian` (then `.git`) above `--cairn`, or `--vault`.
3. A tap comes back as `Picked: seed 1 (pick:dial:1)`. Run `cascade pick dial 1 --project <project>` (MCP: `pick { "ladder": "dial", "variant": 1 }`).
4. Reply with the locked image, `![[<that option's image>]]`, and the lock id.

## Checks that fail a run (`cascade.assert.*`)

Put the check in the graph instead of a script beside it:

```sh
cascade node add index.cascade NotBlank --name poster-not-blank --set 'message="the poster rendered empty"'
cascade connect index.cascade render.image poster-not-blank.image
cascade node add index.cascade cascade.assert.Range --name density-ok --set min=0.2 --set max=0.8
cascade connect index.cascade stats.density density-ok.value
cascade run index.cascade --json      # exit 1: { "ok": false, "error": { "message": "Assertion failed in \"density-ok\" (cascade.assert.Range): value 0.93 is outside [0.2, 0.8]." } }
```

`Range` (a finite number in `[min, max]`), `Equals` (JSON-equal to `expected`, numbers within `tolerance`), `True`, and `NotBlank` (a PNG or PPM that is not one flat colour within `tolerance`, nor fully transparent). Each passes its input through and runs when the graph runs whole, or when the `--node` you name is downstream of it. An image wired only into assertions is still saved by `--out`. Headless only for now; see `doc/NODE_REFERENCE.md`.

## Studio's fast kernels: cross-origin isolation (`CASCADE_STUDIO_ISOLATION`)

Studio cooks image nodes on libvips in WebAssembly (wasm-vips), which a browser only allows in a cross-origin isolated page. The Studio server therefore sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every response, and `Cross-Origin-Resource-Policy: cross-origin` on everything but `/api`, so an isolated parent page can embed it. On the 8 MP six-node test graph a cold settle takes 2.7 s instead of 7.9 s, and a Blur edit 0.2 s instead of 11.8 s.

- **Plain http on a LAN or tailnet address stays on the JS kernels.** Browsers grant isolation only to https and localhost; the same headers change nothing there, and Studio cooks as before, slower. The console says which one is active: `[Kernels] wasm-vips (libvips in WebAssembly)` or `[Kernels] JS kernels (slower): <reason>`. Serve remote Studio over https to get wasm (next item).
- **Remote Studio over https (`--https`).** Opt in with a certificate and key: `cascade . --host kuro.tailnet.ts.net --https --tls-cert kuro.tailnet.ts.net.crt --tls-key kuro.tailnet.ts.net.key`, then open `https://kuro.tailnet.ts.net:3030`. The browser sees a secure context, the COOP/COEP/CORP headers above take effect, and the console reads `[Kernels] wasm-vips`. Naming `--tls-cert` and `--tls-key` is enough (`--https` is implied); the same pair can come from `CASCADE_STUDIO_TLS_CERT` and `CASCADE_STUDIO_TLS_KEY`, and `CASCADE_STUDIO_HTTPS=1` turns it on (a flag wins over the environment). One without the other, or `--https` with no files, is an error: Cascade never falls back to http silently and never makes a certificate itself. On a tailnet, `tailscale cert kuro.tailnet.ts.net` writes both files (enable HTTPS certificates in the Tailscale admin console first); mkcert or any CA certificate works too, and it must name the host you type in the browser. Tailscale certificates last 90 days: run `tailscale cert` again and restart Studio (`cascade serve restart`) to pick up the new files. `cascade serve start|restart|install` accept the same three flags, store absolute paths, and reuse them next time. Plain http (no flags) is unchanged, so a LAN browser on an `http://` address keeps the JS kernels. Alternatively `tailscale serve --https=8444 http://127.0.0.1:3030` terminates TLS in front of a loopback Studio started with `--host 127.0.0.1 --trusted-host <name>:8444`; no flags are needed on Cascade then.
- **Embedding Studio (the Cairn tab).** The parent page must itself be isolated (COOP `same-origin` + COEP) and its iframe needs `allow="cross-origin-isolated"`. Without the attribute Studio still loads inside the frame, on the JS kernels.
- **Opting out.** `CASCADE_STUDIO_ISOLATION=off` sends none of these headers. `CASCADE_STUDIO_ISOLATION=credentialless` sends `Cross-Origin-Embedder-Policy: credentialless` instead of `require-corp`; Chrome and Firefox honour it, Safari does not (no isolation there, so JS kernels). The default `require-corp` works everywhere because Studio loads nothing cross-origin without CORS; a page you add that loads cross-origin images or scripts without CORS needs `credentialless` or `off`.
- **Compressed files.** `npm run build` writes `.br` and `.gz` next to Studio's wasm, JS, CSS, SVG and JSON, and the server sends them under the original type (`application/wasm`) when the browser accepts them: the vips wasm goes out as 1.6 MB instead of 5.2 MB.

## Debug output and environment (`.cascade/runs/`, `--env`)

Every run's trace in `.cascade/runs/<time>-<graph>.json` holds, per node, what it printed while it cooked: `console.log/info/warn/error/debug` from the node, and its Python stages' stderr, as `logs: [{ level, text }]` (500 lines per node, the rest counted in `logsDropped`). `run --json` gives the same lines as `data.logs: [{ node, level, text }]`. A failed run writes its trace too, and the error ends with `Run trace: <path>`. Each run (one per frame with `--frames`) carries `ms`, the cook; `frameMs`, the whole frame to its outputs on disk; and `saveMs`, the difference (collecting and writing the outputs), beside each node's own `ms`.

`--env NAME=value` (repeatable) sets a variable for the run: Python stages, the warm stage worker and `cascade render`'s worker processes see it, so `CLOUD_ANALYST_ONLINE=1` no longer needs a shell prefix. The trace records the names under `env`, never the values. The MCP `cook` and `render` tools take `env: { NAME: "value" }`.

## Python for stages (`cascade.json` `python`)

A project whose stages import numpy or Pillow declares them, and Cascade keeps a virtual environment for it in `.cascade-cache/python/venv` (inside the project, never system-wide):

```json
{
  "exec": { "stages": { "entrypoint": "runtime/node_cli.py" } },
  "python": { "requirements": ["numpy", "Pillow>=10"] }
}
```

`requirements` is a list of pip specifiers or a project-relative requirements file; `interpreter` (default `python3`) is what creates the venv. `cascade doctor` reports it as `current`, `missing` or `stale` (cascade.json changed since it was built); `cascade doctor --fix` creates or rebuilds it, moving an old one to `.cascade-cache/python/_archive/`. With none declared, doctor fails when a stage source imports numpy and the stage interpreter cannot (`stage imports`), which is how a project on the system Python renders nothing. While one is declared, stages run under its interpreter instead of a bare `python`/`python3` in `exec.stages.python` (a project-relative executable there still wins), and a stage call with the environment missing or stale fails with the command that fixes it, rather than later on an `ImportError`. MCP: `doctor { "fix": true }`.
