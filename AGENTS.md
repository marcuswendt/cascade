# Cascade agent guide

Cascade is a reusable generative-design graph runtime with an optional Studio UI. Keep authored algorithms independent from the editor so a graph can run in Studio, on a server, or in a UI-free browser host when its declared execution locus and capabilities are supported.

## Start here

- `DESIGN.md` — product and architecture source of truth.
- `ARCHITECTURE.md` — repository boundaries and dependency direction.
- `CHANGELOG.md` — what each release changed, newest first. Read it before assuming how a recent feature works.
- `doc/NODE_REFERENCE.md` — every built-in node with its declared ports, generated from the definitions. Read it instead of searching `src/nodes/` for what a node does; regenerate with `npm run build:node-reference` rather than editing it.
- `packages/contracts/` — public types, deterministic node definitions, capabilities, and schemas.
- `packages/runtime/` — environment-neutral loading, validation, scheduling, and headless APIs.
- `src/editor/` — Svelte Studio only; never put runtime behavior here.
- `server/` — project-scoped Node host, compilation, assets, Python, and shell transport.
- `spec/` — accepted behavior specifications. Read the relevant spec before changing a file format or public API.
- `tests/` — executable behavior contracts, including performance and end-to-end authoring workflows.

## Project convention

A Cascade project is an ordinary directory or Git repository:

```text
my-project/
├── cascade.json          # optional host policy and project settings
├── index.cascade         # default graph; more .cascade files are allowed
├── AGENTS.md             # written by `cascade new`; authoritative for that project
├── nodes/
│   └── Multiply/
│       └── index.ts      # project.Multiply
├── assets/
├── panels/
│   └── AssetBrowser/
│       └── index.ts      # optional Studio-only project panel
├── package.json
└── tsconfig.json
```

Use `cascade new <name>` to create a project and `cascade node <Name>` to scaffold a custom node in one. Run `cascade .` from a project root to open Studio, `cascade validate <graph.cascade>` for validation, `cascade check <graph.cascade>` for static definition/type checks, `cascade inspect <graph.cascade>` for a JSON summary, `cascade run <graph.cascade>` for headless execution, and `cascade run <graph.cascade> --frames 1-100` for an offline image sequence. `cascade render <graph.cascade> --node <id>` renders an animation across worker processes (`--workers N`, default cores minus a few) and encodes a half-size H.264 preview (`--final` full size, `--prores` a master); a node must write each frame to its own file (frame in the name, or `saveImage(…, cachePath(…))`), and one that writes a fixed path is refused before the render starts. `cascade projects` shows or sets the default projects directory.

Never hand-edit a `.cascade` file. Change graphs with `cascade node add|rm`, `connect`, `disconnect`, `set`, `node color`, `node caption`, `annotation add|set|rm` (text, sticky, frame) and `subnet create|move|dissolve` (or `cascade edit` for a batch); they check the edit like `cascade check`, keep the diff minimal and place new nodes. They never re-lay the rest: after creating a graph or changing one substantially, run `cascade graph layout <graph>` (positions only; `--in <subnet>`, `--pin <id>`), and read the layout score `cascade check` prints. An edit that makes a graph harder to read warns. Every command takes `--json`, and `cascade mcp` serves the same operations as MCP tools. Read `doc/CLI_REFERENCE.md` and `doc/MCP.md`.

For agents working headlessly: `cascade help node <type>` prints a node's ports, description, category and tags from the installed package, and `cascade help node --search "<words>"` / `--category <c>` finds a node by task (do this before writing Python or building a node); `cascade run <graph> --out <dir> [--out-node <id>]` saves image outputs as `<node>[.<port>].<ext>` (and `run --json` lists them in `data.images`); `cascade.assert.*` nodes fail a run with a readable message; what nodes and stages print is in the run trace under `.cascade/runs/`; `--env NAME=value` replaces a shell prefix; `cascade doctor --fix` builds the Python environment a project declares in `cascade.json` `python`; every MCP tool takes `project` to work in another directory. To have Marcus choose a variant on his phone: `cascade ladder <graph> <node> --name <name> --seeds a,b,c --cairn <Substrate vault>/<space>/_attachments/ladders/<id> --json`, post `data.cairnChoice` (a `cairn:choice` fence, at most 8 pictures) in the Cairn chat as is, and when "Picked: <label> (pick:<id>:<n>)" comes back run `cascade pick <id> <n> --project <project>` and reply with that locked image (`doc/CLI_REFERENCE.md`, "Picking a ladder variant in Cairn").

`cascade build <graph.cascade> --out <new-directory>` exports a static browser
player. Use repeatable `--asset <project-relative-file>` for inputs whose paths
are computed in code. Read `doc/WEB_PLAYER.md` before exporting: server stages
and dynamic modules are not supported, assets must be explicit, and an existing
output directory is never overwritten. Serve the result over HTTP, not file://.
`cascade export <graph.cascade> (--plan | --out <dir>)` exports the graph's
`editor` section (published parameters, outputs, presets) as a shareable static
editor. Read `doc/EDITOR_EXPORT.md` first. The export is an allowlist: live
sources must be frozen (`cascade freeze`), and `licensed/`, hidden and
gitignored files are refused. Scenes round-trip through the editor, Studio and
`cascade run --scene`.
The player is an application host under `src/player`, not another graph engine.
Each embed owns an iframe realm, assets, IO bridge and GPU lifecycle. No Studio
imports or `/api/*` dependency may enter the static deployment.

## Launch Studio

For a browser on the same machine, use the secure loopback default:

```bash
cascade . --port 3030
```

For a workstation reached by hostname over a trusted VPN or LAN, bind the
network interfaces and allow the exact hostname in the browser URL:

```bash
cascade . --host KURO --port 3030
```

Open `http://KURO:3030`. Before launching,
check that the intended port is free or belongs to the expected Cascade process;
never start a second instance on an occupied/default port or kill an unknown
process. Verify the named route after startup:

```bash
curl -fsS http://KURO:3030/health
curl -fsS http://KURO:3030/api/graph
```

For a Studio that should stay up, use `cascade serve` instead of a `screen`:
`cascade serve start <project> --host KURO --port 3030`, then
`cascade serve status [project] --json`, `logs`, `restart` and `stop`. It keeps
one supervisor per project, restarts a crashed Studio, and stops the Python
worker with it. If the host is unavailable (Tailscale down) Studio binds
`127.0.0.1` and moves back when the host returns; `status` shows the actual
binding. Never stop or restart a served Studio you did not start.

Remote access is explicit: a specific non-loopback `--host` is also the default
trusted browser hostname. Use `--trusted-host` only when the bind address and
browser hostname differ. Hostnames are exact and case-insensitive; wildcard
binds are rejected. Unknown flags and invalid ports are fatal. Every peer that
can reach this interface can access trusted project APIs, so use an authenticated
private VPN/interface and never expose Studio directly to the public internet.

Project panels are trusted Studio extensions, not graph/runtime modules. Put them in `panels/<name>/index.ts`, type them from `cascade/studio/panel`, and return an instance disposer from `mount`. A parameter action such as `panel:asset-browser` opens one. Never import a project panel from a node, runtime host, or headless application.

## Where a node goes: project, commons, core

Use what exists first, in this order:

1. Is there a node for this? Use it.
2. Can existing nodes be combined to do it?
3. Can a setting or an expression on an existing node do it?
4. Would one new option on an existing node do it?
5. Write one small new node, taking and giving the shared data types (`geometry`, `image`, `scene`, `camera`).
6. Very specific drawing code: one packed node, its description marked "to break up". `cascade piece` writes one; it is the last resort.

**Before building, list in a few lines what you will reuse and what is missing.**

Search in plain words (`cascade help node --search "scatter dots over a shape"`): it ranks core, commons and project nodes by how well they match. `cascade node <Name> --why "<line>"` records why existing nodes do not do, as the definition's optional `why`. Recipes from built-in nodes: `doc/PROJECT_AUTHORING.md`, "Recipes from existing nodes".

Marcus, 21 Dec 2026: "Anything that is only used once should live in the project by default. If it's shared by several projects it can live in commons. If it's basically required by almost every project or is incredibly fundamental, it should live in Cascade Core."

- **Project (default).** Every new node starts in `<project>/nodes/<Name>/`: client, pitch and one-off nodes, a project's look and data shapes. The project imports commons' nodes with `cascade.json` `"nodes": {"from": ["../commons"]}` (not `"libraries"`): searched after its own `nodes/` (local wins), read-only, named `project.<name>` like local nodes, so a move changes no graph.
- **Commons (earned).** Only an operation two or more projects use. The bar: a general name with no client or project prefix; full metadata (description, category, tags, every prop and input described); an example graph and a golden; no project defaults. Promote by moving, never copying, and leave a node map (`aliases` in `cascade.json`) so old graphs still load. Commons is a high-quality standard library, never a dump for one-off nodes. Full text: the commons repo's `AGENTS.md`, "What belongs in commons".
- **Core (essential).** Only fundamental datatypes and operations nearly every graph needs. Never project, client or look-specific code, and core never names a project (hide a node by `category: 'project'`, not by its name). Keep it lean.

`cascade help node` prints a one-line reminder of this; detail in `doc/PROJECT_AUTHORING.md`, "Where a node goes".

## Create a deterministic node

Two node styles exist and both are supported. A **definition-v1** module exports a literal `definition` and a typed `execute(context)`; it is statically inspectable and is what `cascade check` requires. A **dynamic** module exports `execute(node, graph)` and declares its ports and parameters imperatively inside it. Studio cooks both through `src/nodes/definition/projectDefinition.ts`. The CLI supports stills and frame sequences for fully deterministic graphs and for supported dynamic graphs, but rejects graphs mixing the two execution styles. Prefer definition-v1 for new nodes; inspect a project's current modules before assuming its style. Do not call dynamic modules "legacy" in user-facing guidance.

A definition-v1 module looks like this:

```ts
import type { NodeDefinition, NodeExecutionContext } from 'cascade/contracts';

export const definition = {
  apiVersion: 1,
  label: 'Multiply',
  runsOn: 'portable',
  inputs: {
    value: { kind: 'data', type: 'float', default: 0 },
    factor: { kind: 'data', type: 'float', default: 2 }
  },
  outputs: {
    result: { kind: 'data', type: 'float' }
  }
} as const satisfies NodeDefinition;

export function execute(context: NodeExecutionContext<typeof definition>) {
  context.outputs.result.set(context.inputs.value * context.inputs.factor);
}
```

Definition rules:

- **Node metadata (the library contract).** Every library node, in core and in commons, declares `description` (what it does, a sentence or two), `category` (one of `NODE_CATEGORIES`: load, adjust, mask, composite, layout, type, generate, upscale, export, video, analysis, data, project), optional lower-case `tags` (search words), a `description` on every prop and input, and typed ports. `cascade help node [--category <c>] [--search "<words>"] [--all]` and MCP `node_help` read them; nodes whose `category` is `project` are hidden unless `--all`. Check for an existing node with `--search` before building one. `tests/builtin-metadata.test.ts` enforces it for built-ins; full guide in `doc/PROJECT_AUTHORING.md`, "Describe the node".
- **Rename or fold a node, never delete its id.** Add `replaces: [{ module, props?, set? }]` to the keeper's definition, or a project `cascade.json` `aliases` map when the keeper lives elsewhere. Old graphs load with a `node/deprecated-alias` warning (graph files are not rewritten; `cascade check --fix` does it), and `help node` hides the old id. `ppi` also works for `dpi`, and `go`/`approve` for `enabled`. Guide: `doc/PROJECT_AUTHORING.md`, "Rename or fold a node".
- **Pin a version, never edit a pinned one.** `project.<name>@N` in a graph names version N (`nodes/<name>@N/`, or `nodes/<name>/` when its definition `version` is N); a bare name is the current version. Before changing a node that a graph pins at its current version, copy the folder to `nodes/<name>@N/` and raise `version`. A missing version is `node/missing-version`. Guide: `doc/PROJECT_AUTHORING.md`, "Version a node and pin it".
- Export `definition` as a literal and `execute` as computation only.
- Keep the definition JSON-like. Parentheses, arrays, `as const`, and `satisfies` are valid; calls, spreads, computed properties, and imported constants are not.
- Declare `runsOn`: `portable`, `browser`, or `server`.
- For equivalent browser/server implementations, keep one portable definition
  and have the host registration select the executor. Never expose execution
  location as an artist parameter; parity-test the shared contract.
- Declare every capability used. File, Python, and shell access are server-only; WebGL is browser-only.
- `context.nodeId` identifies the instance for namespaces such as `cachePath(context.nodeId, '.png')`; it does not grant access to siblings or hierarchy. A final output may instead have an artist-authored filename.
- Vector props support `min`, `max`, and `step`, shared across components. Props may declare a default `expression`; an explicitly saved value overrides that default, including when it equals the numeric default.
- WebGPU nodes declare `gpu` and use its shared device and per-node `cache`. Portable GPU nodes can run through optional Dawn in the CLI; browser-only declarations remain refused. Import constants, `renderTarget`/`writeTexture` (texture in, image ref out; needs `assets` too) and explicit `readTexture` (RGBA8 only) from `cascade/gpu`. A `texture` port passes a live GPU texture made with `outputTexture` to the next node (doc/PROJECT_AUTHORING.md, "Texture wires"); an `image` port still carries an image file. The opt-in `cascade run --gpu-runs` cooks chains of Levels, Invert, Curves, Blur and Composite as one Dawn run inside the runtime (planner in `packages/runtime/src/gpuRuns.ts`, runner in `builtins/image/gpuRuns.ts`, backend in `src/cli/gpuRunBackend.ts`); libvips stays the default and the fallback, and nodes named by `--node`/`--out-node` are never fused. See `doc/HEADLESS_GPU.md` for bounded agent renders, diagnostics and hardware tests.
- Treat graph wires as the primary data boundary. A node may observe only its connected inputs, its props, and declared host capabilities; it must not inspect sibling nodes or the graph to discover data.
- Deterministic node modules may not retain module-level mutable values, access ambient state such as `globalThis`, browser storage, or `process`, run top-level effects, or import sibling node implementations. `cascade check` reports these as `architecture/*` diagnostics. Pure module-level helpers are allowed: function declarations, and `const` values that cannot change (literals and arithmetic, `Math.PI`, arrow functions, arrays and objects under `as const` or `Object.freeze`). `let`, `new Map()`, a bare `[]`/`{}`, a regex or any other call is module state.
- A cache may memoize computation from wired inputs, but it must never supply unwired data. Make cache use an explicitly labelled prop and keep cache keys derived from the complete wired input and relevant props.
- Keep model/provider integrations in the project. Cascade core has no Google,
  Anthropic, OpenAI, or generic `ai` capability. Use normal typed outputs such
  as `image` or `asset`, and choose the actual execution path explicitly.
- Use exact Cascade core types or a namespaced project type such as `project.palette`.
- Never execute a module to discover its ports or metadata.

Use the runtime-native core vocabulary before creating a project wrapper:

- `cascade.core.Input` / `cascade.core.Output` define the public graph or subnet boundary.
- `cascade.core.Subnet` contains nested nodes.
- `cascade.core.Switch`, `Merge`, and `Select` provide deterministic routing.
- `cascade.core.Null` passes any value through unchanged so downstream wiring can remain stable while upstream branches are reorganized.
- `cascade.core.Random` maps explicit integer `seed` and `sample` inputs to a stable float in `[0, 1)`.
- `cascade.core.Remap` maps scalar ranges and optionally clamps via its `clamp` prop.
- `cascade.core.Camera` emits the one `camera` type, following Houdini's `/obj/cam`: `translate` and `rotate` (degrees, XYZ) with an optional `lookat`, and a lens given as `focal` and `aperture` in millimetres rather than as a field of view. A camera looks down its own **-Z** with **+Y** up. `resolution` is on the camera because Houdini derives the vertical aperture from the frame shape, and it is one `vec2i` rather than Houdini's `resx`/`resy` because the vec rule below is the more specific one. Every derivation — the basis, the view and projection matrices, the horizontal and vertical angles — lives in `packages/runtime/src/camera`; never derive them a second time in a renderer. With its last input, `frame`, wired, the camera keeps its angle and moves to fit that scene (`geometry/frame.ts`), afresh at each frame.

The geometry set is reserved the same way, under `cascade.geo.*`:
`Rectangle`, `Circle`, `Transform`, `Merge`, `CopyToPoints`, and `SvgExport`.
They all speak the one `geometry` type, so any output fits any input, and they
follow Houdini's parameter names where Houdini has an equivalent node. Geometry
is +Y up; the flip into SVG's frame lives in `SvgExport` alone.

A `vec3` input may set `alsoAccepts: ["vec2", "float"]` to take those wires and
saved values too. The body gets the value as given and widens it with
`widenToVec3`. `Transform` uses it so graphs from its 2D days cook the same.

Solid models are the same `geometry`: closed `poly` faces over a 3-wide `P`,
wound counter-clockwise from outside, neighbours sharing points. `Box`,
`Sphere`, `Tube` (a cone when one radius is zero), `Torus` and `Grid` make them;
`Transform` moves 2D and 3D geometry (2D stays 2D unless it leaves the plane); `Normal` writes `N`; `MeshCheck`
reports whether geometry is a closed solid and where it is not. An operation
that needs a solid calls `requireSolid` and never repairs its input.
`Boolean` joins, intersects or cuts solids with many cutters in one batch, and
keeps attributes and groups. Its kernel (Manifold) is reached only through
`src/nodes/geo/manifoldKernel.ts`, which hosts supply as `assets.solids`. Static
exports ship it only for a graph with a Boolean (`src/cli/solidExport.ts`): add a
new node that needs the kernel to the list there.

`cascade.pop.*` uses geometry-native particle state; forces accumulate and the
solver integrates once. `cascade.core.Feedback` owns previous state and bounded
history, including nested loops. Trails are geometry, not a second canvas
history. A checkpoint is only an accelerator: cold and warm runs must match
complete geometry and trails. `cascade.scene.*` assembles geometry, camera and
lights; the renderer draws lines and points, shades 3D faces that share an edge
(`geometry/shade.ts`, flat, one light fixed to the camera), and ignores lights.
Read the generated reference for the complete library rather than extending
the partial vocabulary examples in this guide.

These modules are reserved and need no file under `nodes/`. Do not override a
`cascade.core.*` module or use ambient random/time state in a portable node.
Time and randomness reach a parameter as an expression or a keyframe channel,
which is why a node reading the clock itself is still wrong.

Anything with an x and a y is **one** `vec2`, not two floats — likewise `vec3`
and `vec4`, and `vec2i`/`vec3i`/`vec4i` for integer counts and pixel sizes.
Positions, offsets, sizes, scales and resolutions are single ports. Two floats
that are really one vector cannot connect to a `vec2` output, cost two
Inspector rows and two keyframes, and let a graph carry an x without its y. The
type system knows what a `vec2` is; nothing tells it that `offset_x` and
`offset_y` are related. Split them only when the components differ in kind.

## Animation, expressions, and parameters

- **`resolvePropBinding` in `packages/runtime/src/params/resolve.ts` owns binding precedence:** channel, expression, value. Studio's `Node.evalParm` and the neutral runtime both call it with their own expression scope and frame. Never read `prop.value` to obtain an animated parameter or implement a second precedence rule.
- **A parameter is one store.** `param()` declares the parameter; the value, the expression and the channel live in the prop of the same name. `NodeParameter.value` reads *resolved*; `rawParameterValue()` reads what the author typed, and is what serialization and cache keys must use. `param()` is re-declared on every cook of a dynamic node, so it must stay idempotent — it may never reset a value, an expression, or a channel.
- **Mechanisms belong to the runtime, composition to the host.** `packages/runtime/src/expressions` owns preprocessing, scope and the maths library; `packages/runtime/src/animation` owns the channel model, sampling, interpolation, serialization and frame-range walking. Both depend only on contracts. Do not implement interpolation, a frame clock, or a second `$T` anywhere else.
- **The serialized shape is owned by contracts** (`packages/contracts/src/animation.ts`): a channel is `{ keys: [{ frame, value, interpolation? }] }` inside the node's `props`, with `interpolation` omitted when it is the `smooth` default. There is no timeline section in the document, and adding one would need reconciling on every rename, delete and embed.
- Bare trigonometry is **radians**, deliberately unlike Houdini; `sind`/`cosd`/`tand`/`radians()`/`degrees()` exist for formulae carried over. Only `ch()`, `chs()` and `chv()` are scanned for dependencies, so a new way to reach another parameter also needs a dependency pattern or it will not recook.
- The deterministic runtime resolves parameter animation through `setFrame`, `setFps`, and `run({ frame, fps })`. `cascade run --frames` supports fully definition-v1 graphs when the Node host can supply their capabilities. A browser-only node still cannot run in that host.
- Studio's timeline supplies the playhead and fps to the engine; its range and loop setting are panel state. Parameter channels are saved in the document, but playback settings are not.

## Agent sessions

`server/src/agent` is a project host service at the same layer as shell and Python, under the same policy. Read the file headers there before changing it; they carry the reasoning.

- A run is keyed by agent alias and document, and **owned by the server**. The request that starts it is only the first reader, and a closed socket detaches a reader. Never tie a run's lifetime to a request: a browser reload sending SIGTERM to an agent mid-edit is the fault this design exists to prevent.
- The server drains the child's stdout whether or not anyone is attached. An unread pipe strands the agent.
- The transcript is a bounded ring with absolute sequence numbers. A reader attaches with `since`, gets one `attached` event carrying `running`, `replayed` and `dropped`, then the replay and the live stream with nothing awaited in between. Report `dropped` rather than hiding it; a transcript that silently loses its middle reads as an agent that did something inexplicable.
- Executables resolve server-side from the `commands` allowlist in `cascade.json` — the shell service's allowlist, deliberately the same one. A path from the browser is never accepted, and `agent.<alias>.args` supplies fixed flags. The routes need the capability token and are absent when sensitive capabilities are not allowed, so transport is NDJSON over POST rather than SSE.
- Cancellation signals the process group, because agents spawn children.
- Freshness is a watcher, not a poll: `server/src/graphWatch.ts` publishes `.cascade` changes over SSE and `src/editor/graphDocumentWatch.ts` fingerprints the document with volatile metadata stripped, so Studio's own save does not return as an external change. A reload is declined while there are unsaved edits rather than picking a winner. Every writer replaces a `.cascade` file through `saveGraphFile` (`server/src/graphSave.ts`), naming the revision it read; a stale one is refused. Studio keeps that revision per open document (`src/editor/projectGraphApi.ts`) and answers a refusal with a dialog: take theirs (mine is kept as `<name>.copy-<date>-<time>.cascade`) or carry on in a copy.

## Navigate and edit graphs

- `.cascade` documents keep nodes and annotations in flat arrays. Nested elements carry `parent: '<subnet-id>'`; their positions are relative to that subnet.
- Element IDs are globally unique. Connections address node and port IDs, not array positions.
- Preserve unknown metadata and existing source fields when editing a graph.
- Validate hierarchy, ports, and connections together. Do not partially mutate a live graph and then repair it.
- Use the runtime/controller APIs for structural edits when available; do not reach into `_elements`, `_children`, connection arrays, or editor stores.

## Boundaries

- Contracts have no runtime dependencies.
- Runtime depends only on contracts and contains no DOM, Svelte, Express, Node filesystem, or child-process imports.
- Hosts inject capabilities explicitly.
- Studio uses `StudioGraphController` over its compatibility `Graph`/`Node` engine and reuses runtime mechanisms. Custom frontends consume the neutral runtime directly; full Studio migration remains incomplete.
- User modules are trusted project code, not a sandbox. Static definitions improve tooling and portability, not isolation.
- Keep legacy support inside the existing Studio/CLI compatibility engine; do not spread compatibility branches into the deterministic runtime.
- `src/engine`, `src/nodes`, `src/cli` and `src/player` never import the Studio editor (`src/editor`, `src/App.svelte`); the server never imports `src/`. `tests/architecture-layers.test.ts` enforces these and the two above, and allows no new import cycle.

## Change workflow

Use Node.js 26 or newer. Cascade compiles with TypeScript 6 (the
`typescript` dependency: the CLI and server use its JS API, and svelte-check
runs on it). The plain-tsc gates in `scripts/verify.mjs` run on TypeScript 7
(the `typescript7` devDependency), which reports the same errors about seven
times faster; keep code clean under both.

1. Add or update a focused regression test.
2. Make the smallest change at the owning layer.
3. Prefer deletion or an existing utility over another wrapper.
4. While iterating, run the focused test or `npm run verify:fast` (types for src, tests and server, the node reference, the architecture ratchets, and `vitest related` for the files you changed). Before you commit, run `npm run verify`: it builds the packages, then runs the typechecks, `check:packages`, svelte-check, the whole vitest suite (the timing tests in `tests/performance` are the `perf` project, run only by `npm run verify -- --perf` before a release; count-based assertions stay in `tests/*.test.ts`), the package tests and the Studio bundle budget, stopping at the first failure. It never touches `dist/`, and stops first when `dist/contracts`, `dist/runtime` or `dist/kit` is older than its sources in `packages/`: run `npm run build:cli`, then verify again. Run `npm run build` and `npm run build:cli` only when you need the built CLI or Studio; both replace `dist/` only on success, so a failed build leaves the previous CLI working. `build:cli` skips the package build when every `packages/*/dist` is newer than its sources (`-- --force` rebuilds them). For a runtime or CLI change, `npx vitest run --project node` runs the suite without the Studio component tests. `git push` runs a pre-push gate (`.githooks/pre-push`, installed by `npm install`): when the pushed commits touch code it runs `verify --push` (the fast gate, svelte-check alongside, and the tests related to the pushed files), 10–14 s. It checks the working tree, so someone else's uncommitted edit can fail it; `git push --no-verify` skips it once, and it does not replace `npm run verify` before you commit.
5. For package/public API changes, also test the packed tarball from an empty temporary project.
6. When a built-in definition or a node library registry changes, regenerate the node reference with `npm run build:node-reference` and commit the result. `verify` fails on a stale one (`npm run check:node-reference`).
7. The ratchets in `tests/architecture-*.test.ts`, `scripts/bundle-budget.mjs` and the test type-error list in `scripts/verify.mjs` only go down. When one fails, fix the code: split the file, move the shared code down a layer, break the cycle, lazy-load the new Studio code. Never add to a list or raise a number; when your change lowers one, lower the number in the same commit.

### Where a change goes

| To add | Touch |
| --- | --- |
| A node in a project | `cascade node <Name>`, then `nodes/<Name>/index.ts` (see "Create a deterministic node") |
| A built-in node in an existing namespace | `packages/runtime/src/builtins/<ns>/<node>.ts`, its entry in `builtins/<ns>/index.ts`, a test in `packages/runtime/test/`, then `npm run build:node-reference` |
| A built-in namespace | `packages/runtime/src/builtins/<ns>/` and `builtins/index.ts`; Studio's `src/nodes/<ns>/index.ts` and `library.ts`, and `src/nodes/initializeLibraries.ts`; `scripts/build-node-reference.mjs` |
| A CLI verb or MCP tool | One row in `src/cli/verbs.ts`, its handler, and its line in `doc/CLI_REFERENCE.md` (plus `doc/MCP.md` for a tool); `tests/cli-verbs.test.ts` checks the docs |
| A graph edit operation | `packages/runtime/src/edit/operations.ts` and `graphEditor.ts`, then the verb row above |
| A param type | `packages/contracts/src/values.ts`, `definition.ts`, `validate.ts`; `packages/runtime/src/runtime.ts`; `src/types/coreTypes.ts`, `node.types.ts`, `src/utils/propUtils.ts`; `src/editor/Inspector.svelte`, `CodeEditor.svelte`; `server/src/projectTemplate.ts`; `doc/PROJECT_AUTHORING.md` |
| A Studio panel | `src/editor/panels/<Name>Panel.svelte` and its `registerPanelComponent` (or lazy) line in `src/editor/dockview/DockviewContainer.svelte`; keep it out of the entry chunk if it is not on first paint |
| Shared code for the server and the CLI | `server/src/` (the CLI imports it); pure document code such as the `.cascade` formatter (`formatCompactJSON`) lives in `packages/contracts/src/` |

Do not add dependencies without a concrete need. Do not create extra packages unless they need independent publication or versioning.

## Versioning

Cascade `0.2.0` is the 2026 architecture rework; `0.3.0` added animation and the
agent console. Read `package.json` for the checkout version and `CHANGELOG.md`
for release history and unreleased changes; a local build can contain changes
not yet in the published package. Update the changelog before a release commit. Increment the
root package and CLI patch version for every committed feature or release
change, keeping `package.json`, the lockfile, and CLI output aligned. A minor
bump is for a feature large enough to need its own `CHANGELOG.md` section.
Internal private workspaces do not receive independent versions unless they
become separately published packages.
