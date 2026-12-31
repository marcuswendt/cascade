# Authoring Cascade projects

Cascade projects are filesystem-native. The graph, custom nodes, assets, presets, and host policy live together in an ordinary repository, while Cascade supplies the stable runtime and optional Studio workspace.

## Create and open a project

`cascade new` scaffolds and starts Studio. Stop that initial server before
installing dependencies and reopening the project. This example assumes the
default projects directory; use `cascade projects` to check your configured path.

```bash
cascade new my-artwork
cd ~/Documents/Cascade/my-artwork
npm install
npx --no-install cascade .
```

For a workstation reached by name over a trusted VPN or LAN, bind deliberately
and allow the exact hostname used by the browser:

```bash
cascade . --host KURO --port 3030
```

Open `http://KURO:3030`. Loopback remains the default. Cascade trusts the
specific non-loopback bind hostname; `--trusted-host` is only needed when the
browser uses a different hostname. Wildcard remote binds are rejected.

For an HTTPS reverse proxy that terminates TLS and forwards to loopback, bind
loopback explicitly and allow the exact external hostname:

```bash
cascade . --host 127.0.0.1 --port 3030 --trusted-host cascade.example.internal
```

The proxy must preserve that `Host` value; include a non-default external port
in `--trusted-host` when applicable. Add `--no-open` and visit the HTTPS URL
yourself, since automatic opening still constructs an HTTP URL. Cascade does not configure the
proxy or certificate; the explicit trusted host only admits its browser
authority while the server remains unreachable directly from the network.

Cascade and generated projects require Node.js 26 or newer. Generated
projects use TypeScript 6 so their static node definitions match Cascade's
compiler and definition extractor.

`cascade new` writes a project-local dependency named `cascade` which aliases
the published `@field/cascade` package. Install it before using the project's
npm scripts:

```bash
npm install
npm run check
npm run validate
```

That dependency uses a caret range in the CLI's current minor line; the lockfile
records the resolved version. A local Cascade repository may contain newer
work even with the same version number. Record both the version and whether
the project resolves a checkout or a published package when diagnosing a
difference. Use a deliberate local package override
for framework development rather than committing a machine-specific
`file:../../Dev/cascade` dependency to a shared project.

### Pin the core

A sketch pins one published Cascade, exactly, rather than linking the live
checkout, so a change on Cascade main cannot move its pixels until it opts in:

```json
"devDependencies": {
  "cascade": "npm:@field/cascade@0.11.0",
  "@field/cascade-kit": "file:../../Dev/cascade/packages/kit"
}
```

Keep the dependency name `cascade`: imports stay `cascade/io`,
`cascade/stage` and so on, which is what Studio's compiler resolves. Only the
core is pinned; the kit is not on npm and stays a `file:` dependency. Commit
the lockfile, since it holds the core's own dependencies (a newer
`@napi-rs/canvas` shifts antialiasing by a few levels). To move from a link:

```bash
npm install --save-dev --save-exact cascade@npm:@field/cascade@0.11.0
```

If `node_modules/cascade` is still a link afterwards, or npm fails with
`Cannot destructure property 'package' of 'node.target'`, the kit link is the
cause: its target sits inside the checkout, whose own package is
`@field/cascade`, so npm reuses the checkout. Move `node_modules` and
`package-lock.json` aside, install with the kit removed from `package.json`,
then add it back with `npm install --save-dev ../../Dev/cascade/packages/kit`.

To bump: change the version, `npm install`, `npx cascade check <graph>`, and
render a frame to compare. A sketch that needs something only on main (for
example `cascade share` before it ships) keeps the `file:` link and says why in
its README until the next release.

`index.cascade` is the default graph name. A project may contain several `.cascade` files; pass one explicitly when there is no unambiguous default:

```bash
cascade print.cascade
```

The portable project shape is:

```text
my-artwork/
├── cascade.json
├── index.cascade
├── AGENTS.md            # written by `cascade new`, for agents working in the project
├── nodes/
├── panels/              # optional Studio-only extensions
├── assets/
├── package.json
└── tsconfig.json
```

Keep generated output in a project-specific directory such as `renders/`. Keep reusable algorithms in `nodes/` or a normal TypeScript package rather than in Studio components.

Before writing OKLCH conversions, a seeded generator, noise, paper, a pen plot,
an ffmpeg call, a Cairn loader or a disk cache, use the sketch
kit, `@field/cascade-kit` (`packages/kit`, a `file:` dependency). It also
generates the stubs for using another project's nodes without a symlink
(`npx cascade-kit nodes <provider>`). Read [KIT.md](KIT.md). The kit is
outside the core: Cascade never imports it.

## Add a project panel

A project can provide an optional dockable Studio panel without adding UI code to Cascade. Create `panels/asset-browser/index.ts`:

```ts
import type { ProjectPanelApi } from 'cascade/studio/panel';

export const title = 'Assets';
export const icon = 'Images';

export function mount(element: HTMLElement, api: ProjectPanelApi) {
  const button = document.createElement('button');
  button.textContent = 'Use selected asset';
  button.onclick = () => {
    if (api.sourceNodeId) api.setParam(api.sourceNodeId, 'asset_id', 'asset-42');
    api.close();
  };
  element.append(button);
  return () => button.remove();
}
```

Panels are trusted browser code. Cascade discovers literal `title`, `icon`, and optional `rendererTypes` exports without executing the module, then compiles it only when Studio needs it. `mount` may be async and returns an instance disposer; `api.signal` aborts when its dock closes. Panels can call project stages, build media URLs, read/write node parameters, inspect selection, or close themselves.

Reusable panels may live under `shared/panels/`. `shared/` may be a directory or
a project-owned symlink to a sibling library; Cascade confines panel discovery
and compilation to that link's canonical target. A project-local panel with the
same name still wins.

The same module can provide project-owned value renderers without teaching Cascade about project data types:

```ts
export const rendererTypes = ['my-project.asset'];

export const renderers = {
  'my-project.asset': {
    mount(element, props) {
      const draw = ({ value }) => { element.textContent = String(value ?? ''); };
      draw(props);
      return { update: draw, dispose: () => element.replaceChildren() };
    }
  }
};
```

Each renderer instance owns its cleanup. An optional `update` method receives later values without remounting.

To open a panel from the Inspector, add an action prop to a definition-v1 node:

```ts
props: {
  asset_id: {
    type: 'string', default: '', label: 'Choose asset',
    action: 'panel:asset-browser'
  }
}
```

The initiating node ID is captured as `api.sourceNodeId`; `setParam` uses the same history/dirty/cook path as the Inspector, so undo and save continue to work. Panels and project value renderers are Studio-only and are never imported during `cascade run` or by `cascade/runtime`.

### Lay out the Editor panel

A graph's `editor` section decides which parameters the Editor panel shows (doc/EDITOR_EXPORT.md). Four optional keys shape the layout, and a graph that uses none draws as before:

- `editor.tabs` is a tab bar. A parameter names its `tab`, else takes the tab of its folder; rows with none go under the first tab.
- `editor.folders` entries (`{ "group": "Light", "toggle": "fog_on" }`) put an on/off switch in a group's heading. Off greys the folder's other rows; turning it on restores the value it held.
- Number parameters of one group that share a `row` name (`"row": "Scale"`) draw as one X/Y/Z line.
- `disabledWhen` takes the same rules as `visibleWhen`, but keeps the row in view, greyed and not editable.

## Project settings and credentials

`cascade.json` describes the whole folder, so every `.cascade` graph in the repository sees the same non-secret settings:

```json
{
  "name": "My Artwork",
  "credentials": ["image-api"],
  "settings": { "workingWidth": 1400, "outputUnits": "mm" }
}
```

### Node libraries

Built-in nodes live in libraries, one `cascade.<library>.<Node>` namespace each. The standard libraries are always on: `core`, `geo`, `math`, `pop`, `scene`, `image`, `assert`. Existing graphs and commons need no change. The optional libraries `audio`, `anim` and `video` load only when the project declares them:

```json
{ "libraries": ["video"] }
```

`cascade check` (and `validate`) fails with `library/undeclared` when a graph uses a node from an optional library the project has not declared. Standard names may be listed and do nothing; an unknown name is an error.

For library authors: each library folder holds a `library.json` manifest (`name`, `version`, `dependsOn`, `changelog`). A library may import only itself, `core` and the libraries it lists in `dependsOn`; platform code (contracts, engine, `src/utils`) is open to all. `tests/architecture-libraries.test.ts` fails on any other import, and its allowlist is empty and only shrinks.

### Reading another project's data

File reads stay inside the project: a `..` path or a symlink out of it is
refused. To read another folder, declare it as a read-only root:

```json
{
  "reads": ["../other-sketch/data"]
}
```

Each entry is a folder relative to the project (absolute and `~` paths are
refused). The `files` capability's `read`, `list` and `stat`, `cascade/io`'s
loaders and Studio's media route may then resolve into it, whether the path
reaches it with `..` (`../other-sketch/data/points.csv`) or through a symlink in
the project (`data -> ../other-sketch/data`). What counts is where the file
really is, so a symlink inside the read root that points elsewhere is still
refused. Writes into a read root are always refused. The declaration is the
project's, in `cascade.json`, never the graph's; Studio's Project Settings
cannot change it.

### Named exports and a keyed cache

A node with the `files` capability (`runsOn: 'server'`) writes under the name
it gives, never renamed by a content hash, but only into `.cascade-cache/`. To
write a stably named export, such as a ladder's chosen variant, declare the
folder:

```json
{
  "writes": ["renders"]
}
```

```ts
await context.capabilities.files.write('renders/cloud-final.png', bytes, { signal: context.signal });
```

Each entry is a folder inside the project; `..`, absolute paths, the project
root, `nodes`, `.git` and `.cascade` are refused, and a symlink out of a write
folder is refused like any other. `cascade/io`'s `write` and `saveImage` keep
content-hashed names in `.cascade-cache/`: they are intermediates between
nodes, and the hash is what stops a fixed name handing on the wrong pixels.

For a cache a node must find again on the next run, by a key it derives from
everything the bytes depend on, use `files.cache`:

```ts
const { files } = context.capabilities;
const key = `stage/${hashOf(inputs, props)}`;
const hit = await files.cache.get(key, { signal: context.signal });   // Uint8Array | null
if (!hit) await files.cache.put(key, computed, { signal: context.signal });
```

Entries live in `.cascade-cache/keyed/<key>`; keys are letters, digits, `.`,
`_` and `-` in `/`-separated parts, each starting with a letter or digit.
Writes are atomic, so parallel render workers can share one cache. The cache
rule above still holds: it may only memoize work from wired inputs and props.

Read settings without giving nodes write access:

```ts
import { config } from 'cascade/config';
const width = config.number('workingWidth', 1400);
```

Credential values never belong in the project. Cascade reads them from `~/.cascade/credentials.yaml` (or `CASCADE_CREDENTIALS`) and reports only whether each declared name is set. Server stages receive declared values through environment variables. A Studio/browser project node can use Cascade's compiler-injected authorized proxy:

```ts
import { authorizedFetch } from 'cascade/net';
const response = await authorizedFetch('image-api', 'https://api.example.com/v1/render', {
  method: 'POST', body: JSON.stringify(payload)
});
```

`cascade/net` is a published host bridge backed by the Studio server's
`/api/net` route when project code is compiled by Cascade. It is not a neutral
runtime capability and has no useful authority without that installed bridge.
A standalone headless host must provide its own remote-I/O adapter or run the
integration through an injected shell, Python, or application-specific server
bridge.

Browser proxy credentials must declare the exact allowed hosts and header metadata alongside the secret:

```yaml
image-api:
  api_key: "..."
  env: IMAGE_API_KEY
  hosts: [api.example.com]
  header: Authorization
  scheme: Bearer
```

The proxy accepts HTTPS only, refuses undeclared hosts, strips caller-supplied authorization headers, and never returns the credential value to the page. Studio defers its initial cook when a required credential is missing and links to File → Project Settings.

## Design the graph, not one big node

A piece is several nodes, each doing one job: load the data, lay it out, colour it, draw it, export it. The usage survey of November 2026 found the opposite in most projects (1 to 5 nodes of 300+ lines each over `lib/`), which leaves the graph as a parameter panel around opaque code. The graph is the record Marcus inspects, so each node boundary should be a place worth looking at, with the parameters that matter on it.

Clean graph design is clean code design:

- **One responsibility per node**, named for what it does (`layout_rings`, not `main`).
- **Data flows through typed ports**, never through module-level state or files one node writes and another reads behind the graph's back.
- **What varies is a parameter**; seeds, counts and colours are on the node, not constants in the code.
- **Shared helpers go in `lib/` or the kit** (`KIT.md`); the node is the unit you compose and reuse. A helper only this node uses may stay in its file: function declarations and immutable `const`s (`const TAU = Math.PI * 2`, `const PALETTE = [...] as const`, `const lerp = (a, b, t) => …`) pass `cascade check`. Anything that can change between cooks (`let`, `new Map()`, a bare array or object, a regex, a call) is module state and is refused (`architecture/module-state`).

Split a node when it does two of load, generate, style, render and export, or when its `execute` grows past about 150 lines. `cascade check` warns on both (`shape/long-execute`, `shape/mixed-jobs`); the warnings are advice and never fail the check. Drawing with noise and colour is one job's worth of calls, so it only flags a module doing four of the five, or loading and exporting in the same node.

## Add a custom node

Use what exists first, in this order:

1. Is there a node for this? Use it.
2. Can existing nodes be combined to do it?
3. Can a setting or an expression on an existing node do it?
4. Would one new option on an existing node do it?
5. Write one small new node, taking and giving the shared data types (`geometry`, `image`, `scene`, `camera`).
6. Very specific drawing code: one packed node, its description marked "to break up". `cascade piece` writes one; it is the last resort.

**Before building, list in a few lines what you will reuse and what is missing.**

- **Search in plain words:** `cascade help node --search "scatter dots over a shape"` ranks core, commons and project nodes by how well they match. `NODE_REFERENCE.md` has every built-in node's ports.
- **Expressions (step 3):** anything time-based is usually a parameter, not a node. See [Animate a parameter](#animate-a-parameter).
- **Say why (steps 5 and 6):** a definition takes an optional `why: '<one line on why existing nodes do not do>'`. `cascade node <Name> --why "<line>"` writes it; a piece file takes `export const why = '...'`.
- **`cascade piece piece.ts` (step 6)** writes one node and its graph from a file of `settings` and a `draw` function ([CLI reference](CLI_REFERENCE.md)). Edit that file, not the generated `nodes/<Name>/index.ts`.

### Recipes from existing nodes

Built-in nodes only, each cooked and looked at (names without `cascade.`). The first three use a `core.Camera` with `projection: orthographic` into Render, whose `size` matches the camera's `resolution`.

- **Dots over a shape:** `geo.Circle` (the shape) → `geo.Scatter` → `geo.Attribute` → `geo.CopyToPoints` target; `geo.Circle` (the dot) → `geo.PolyExtrude` → its source; then `geo.Attribute` → `scene.Scene` → `geo.Render`. Both circles `type: poly`. First Attribute sizes the dots: `pscale`, `setBy: expression`, `0.03 + 0.1 * (1 - hypot(@P.x, @P.y) / 4)`. PolyExtrude `distance: 0.05`, because Render fills solids and only outlines flat shapes. Second Attribute colours them after the copy: `Cd`, `attributeClass: primitive`, `attributeType: vector4`.
- **Displaced lines:** `geo.Grid` → `geo.Delete` → `geo.CopyToPoints` target; `geo.Rectangle` → its source; then `geo.Resample` → `geo.Mountain` → `scene.Scene` → `geo.Render`. Rectangle `size: [10, 0]` is the line. Grid `plane: xy`, `rows: 60`, `columns: 2`; Delete points `0-119:2` with `keepPoints` leaves one point per line. Resample `length: 0.04`; Mountain `along: direction`, `elementSize: [2.5, 1.6, 1]`.
- **Particle flow:** `core.Time` → `pop.Simulate` frame; `geo.Circle` → its geometry; Simulate `trails` → `scene.Scene` → `geo.Render`. `birth_area: [-100, -100, 100, 100]`, `noise_amplitude: 40`, `noise_frequency: 0.012`, `airresist: 1.2`, `trail_length: 90`, `birth_hue` for colour; pin Time's `frame` (120) for a still. Camera `orthowidth: 200`.
- **Lit 3D form:** `geo.Sphere` → `geo.Mountain` → `geo.Normal` → `geo.Material` → `scene.Scene` → `geo.Render`, with two `scene.Light` (`distant`, and `ambient` at 0.18) into the same Scene. Sphere 96 × 192; Material `setColor: true`, `roughness: 0.35`; wire Material into the camera's `frame` to fit the picture; Render `groundShadow: 0.35`.
- **Finished poster:** `image.Ramp` + `image.Text` → `image.Composite` (`normal`) + `image.Noise` → `image.Composite` (`soft-light`, `opacity: 0.35`). Noise `scale: 0.9`, `iterations: 2` reads as grain. Set the same `resolution` on Ramp, Text and Noise. Any Render above can replace the Ramp.

### Where a node goes: project, commons, core

- **Search covers all three.** A project that has not added commons still sees its matching nodes, marked NOT ADDED, with the command and the `cascade.json` key that add them.
- **Project (default).** A new node goes in your project's `nodes/<Name>/`. Anything used once lives there: client, pitch and one-off nodes, the project's look and data shapes. The project imports commons' nodes (`"nodes": { "from": ["../commons"] }`, below) so it can use what is already there.
- **Commons (earned).** Only an operation two or more projects use, with a general name (no client or project prefix), full metadata (see "Describe the node"), an example graph and a golden, and no project defaults. Promote by moving the node, not copying it, and leave a node map (`aliases` in `cascade.json`, see "Rename or fold a node"). Commons is an essential library of high quality, not a dump for every project's nodes. The full bar is in the commons repo's `AGENTS.md`, "What belongs in commons".
- **Core (essential).** Only fundamental datatypes and operations nearly every graph needs; never project, client or look-specific code. Core stays lean.

When in doubt, keep the node in the project.

#### Importing nodes: `nodes.from`

```json
{ "name": "my-project", "nodes": { "from": ["../commons"] } }
```

- **Shape.** `nodes` is an object; `from` is a list of folders relative to the project, under the same rules as `reads` (`..` is allowed; no absolute paths, no `~`, not `.`). Each folder is another project; its `nodes/` is what is imported. A folder that does not exist is an error naming it.
- **Search order.** A derivative's `nodes/`, then the project's `nodes/`, then each source's `nodes/` in the order listed. The first that has the node wins, so **a local node shadows an imported one** of the same name: copy `../commons/nodes/<name>/` into `nodes/<name>/` to override it in one project.
- **Same name everywhere.** A graph names an imported node `project.<name>`, exactly as a local one. Moving a node from a project into commons (or back) changes no graph. Pins (`project.<name>@N`) resolve across the same layers.
- **Chains.** A source's own `cascade.json` `nodes.from` is followed too: what the project names directly is searched before what those sources import. Each folder is searched once, at its first place (by real path), so a source naming the project, or two sources naming each other, terminates and adds nothing twice.
- **Read-only.** Studio and the CLI never write an imported node. Saving one, or scaffolding a module of its name, fails with `project.<name> is imported read-only from ../commons; edit it there, or copy it into nodes/<name>/ to override it in this project`. Edit it in its own project.
- **Where its code resolves.** An imported node compiles from where it lives, so its relative imports (`../../lib/<name>/…`) resolve inside the source. Library pins (`lib/<name>@N` mapped to a current `lib/<name>/` by its `lib.json`, and a derivative's `libs`) apply to the project's own `lib/` only; from a source, `lib/<name>@N` resolves only as a real frozen folder. Its **npm packages do not**: bare imports resolve from the importing project, so that project needs them in its own `package.json`/`node_modules`. Nor is the source's `cascade.json` inherited: its `aliases`, `libraries`, `settings` and `reads` stay its own; declare what the project needs in the project's `cascade.json`.
- **Seeing it.** `cascade help node --all` lists imported nodes with `(from ../commons)`; `cascade help node <name>` prints `(imported from ../commons, read-only)`, and `--json` carries `from`.

There are two styles. Write **definition-v1** for anything new; the dynamic style is what existing project nodes use and it still cooks everywhere.

| | Cooked by | Checked by |
| --- | --- | --- |
| **definition-v1**: a literal `definition` plus `execute(context)` | the deterministic runtime through `cascade run`, including `--frames`; Studio adapts it into its compatibility controller | `cascade check`, which requires this style |
| **dynamic**: `execute(node, graph)` declaring its own ports and parameters | Studio and the CLI compatibility engine, including `--frames` | `cascade validate` and a cook |

Studio cooks both, and a Studio graph may mix them. `cascade run` picks one host
per document: an all-definition-v1 graph runs through the deterministic
runtime and an all-dynamic graph runs through the compatibility engine. A
mixed CLI document is rejected until the bounded adapter between those engines
exists. Both homogeneous forms support `--frames`; deterministic runs receive
an explicit frame and fps so expressions and keyframe channels resolve
reproducibly. The `AGENTS.md` that `cascade new` writes into a project states
which style that project expects, and it is the file to believe over this one
for a specific project.

### definition-v1

Create `nodes/Multiply/index.ts`. The directory name defines the module ID `project.Multiply`.

```ts
import type { NodeDefinition, NodeExecutionContext } from 'cascade/contracts';

export const definition = {
  apiVersion: 1,
  label: 'Multiply',
  description: 'Scales a numeric value.',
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

The definition is the complete static interface. Cascade and code agents can inspect it without importing the module, build the node UI, validate graph connections, and type-check `execute`. In this style `execute` computes and nothing else: it does not create ports, props, or types.

Parameters are declared as `props`, beside `inputs` and `outputs`, and each takes a `type` and a `default` plus optional `label`, `description`, `min`, `max`, `step`, `control`, `options`, and `accept`:

```ts
export const definition = {
  apiVersion: 1,
  label: 'Blend',
  runsOn: 'portable',
  inputs: { value: { kind: 'data', type: 'float', default: 0 } },
  props: { blend: { type: 'float', default: 0.5, min: 0, max: 1, label: 'Blend' } },
  outputs: { result: { kind: 'data', type: 'float' } }
} as const satisfies NodeDefinition;
```

#### Describe the node: description, category, tags

Every library node (core `cascade.*` and every node in commons) carries the same metadata, because `cascade help node` and the MCP `node_help` tool are how an agent finds a node instead of writing Python:

```ts
export const definition = {
  apiVersion: 1,
  label: 'Blur',
  description: 'Soften an image with a box or Gaussian blur.', // what it does, one or two plain sentences
  category: 'adjust',                                          // one of NODE_CATEGORIES
  tags: ['soften', 'gaussian', 'defocus'],                     // lower-case search words the text above does not say
  runsOn: 'portable',
  inputs: { image: { kind: 'data', type: 'image' } },
  props: { radius: { type: 'float', default: 5, min: 0, max: 100, description: 'Blur size in pixels.' } },
  outputs: { image: { kind: 'data', type: 'image' } }
} as const satisfies NodeDefinition;
```

- `description` (string, at least a few words): the operation, not the implementation.
- `category` (one of `load`, `adjust`, `mask`, `composite`, `layout`, `type`, `generate`, `upscale`, `export`, `video`, `analysis`, `data`, `project`; exported as `NODE_CATEGORIES` from `cascade/contracts`): `load` brings a picture or file in and `export` writes one out; `adjust` changes the pixels of one image; `mask` makes or reshapes a matte and `composite` combines images; `layout` places images on a page or grid and `type` sets text; `generate` makes pixels or geometry from nothing and `upscale` raises resolution; `video` is frames, clips and encoding; `analysis` measures or asserts; `data` is values, bundles and routing with no picture; `project` is a node made for one client or job, hidden from the default list.
- `tags` (optional array of lower-case strings): words someone might type. `cascade help node --search "<words>"` matches name, label, description and tags.
- `icon` (optional): the icon Studio draws on the node, by its Lucide name in PascalCase. Useful ones: `Bell`, `Database`, `File`, `FileText`, `Folder`, `Cloud`, `Heart`, `Restart` (also `RotateCcw`), `Question` (also `CircleHelp`, `CircleQuestionMark`), `Clock`, `Timer`, `Zap`, `Eye`, `Camera`, `Image`, `Layers`, `Network`, `Workflow`, `GitBranch`, `Terminal`, `Tag`, `Gauge`, `Sparkles`. The whole set is in `src/editor/Icon.svelte` and `src/editor/nodeIcons.ts`; a name in neither draws a cog.
- `shape` (optional; one of `box`, `pill`, `dome`, `cup`, `leaf`; exported as `NODE_SHAPES` from `cascade/contracts`): the outline Studio draws the node with. `pill` rounds every corner, `dome` the top two, `cup` the bottom two, `leaf` two opposite ones. Leave it out for the plain box. Any other name is an `invalid-shape` error. A node showing its inline preview is drawn as a panel, without its shape. Give a shape a meaning in your project, such as `pill` for what wakes a loop, and keep to it.
- Every prop and input has a `description`. A prop with a range or unit says it ("Blur size in pixels.").
- Ports are typed: `image`, `vec2`, `float` and so on, never an untyped blob where a type exists.

`cascade help node` lists nodes with their category, filters with `--category <c>` and `--search "<words>"`, and leaves out nodes whose `category` is `project` unless you add `--all` (or ask for `--category project`). In this repository `tests/builtin-metadata.test.ts` fails when a built-in lacks a description, a category or a prop description.

#### Say when a result is not what was asked

Call `context.warn?.(message)` when the result can be used but is not all that was asked for. `cascade.geo.Render` does this when it could not draw a scene's lights. If there is no usable result, throw an error instead. Keep the `?.`, because an older or custom host may not give `warn`.

```ts
if (lights.length && !lit) context.warn?.('The lights were not drawn.');
```

Write whole sentences that say what is missing and what to do about it. Keep the text the same from frame to frame, or an animation says it once per frame.

The message belongs to the result. It is stored in the cache with it and said again when the cached result is used. Results stored by a version older than this feature stay silent until the node cooks again.

Where it appears:

- **Studio:** over the picture in the viewer, for the viewed node and the nodes behind it. When you view a node inside a container, messages from nodes outside that feed it only through the container's own inputs are not shown.
- **Command line:** `<node>: <message>` on the console, once per command. `cascade run --json` lists them in `notices`. `cascade render --json` has them only in `warnings`.
- **Web player and exported editor:** `<node>: <message>` on the browser's console, once.
- **Your own app on `cascade/runtime`:** nowhere, until you listen. Each one is a `diagnostic` event from `graph.subscribe`, with the code `NOTICE_CODE` and the node in `path`.

#### Rename or fold a node

Never delete a module id that graphs may name. Leave an alias, so old graphs keep loading with a warning (`node/deprecated-alias`, naming the keeper) and the old id disappears from `cascade help node`, where the keeper lists it under "Replaces".

On the keeper, when it replaced a node in the same library:

```ts
replaces: [
  { module: 'project.upscale-magnific', props: { scale: 'factor' }, set: { engine: 'magnific' } },
],
```

`module` is the old id. `props` renames old prop names to new ones (`{ "<old>": "<new>" }`). `set` pins values the old node implied (an engine, a preset); a value the graph sets itself wins. Chains (a replaced by b, b by c) compose. A module that still exists is never treated as an alias.

When the keeper lives elsewhere (a commons node folded into core `cascade.image.Crop`), put the map in the project's `cascade.json`:

```json
{ "aliases": { "project.still-crop": { "module": "cascade.image.Crop", "props": { "w": "width" }, "set": { "anchor": "center" } } } }
```

The graph file is not rewritten on load. `cascade check <graph> --fix` (MCP `check` with `fix`) rewrites it to the keepers, once, when you want the warning gone.

Prop spellings have core-wide aliases: a prop `dpi` also accepts `ppi`, and `enabled` also accepts `go` and `approve`, wherever a definition declares the convention name and not the old one (warning `node/deprecated-prop-alias`; `check --fix` renames them). Name a new prop `dpi` or `enabled`, not the old spelling.

The value type `mesh` is retired: solids and surfaces are `geometry`. A project node or a subnet Input or Output that still declares `mesh` loads, connects and passes values through as before, with a `node/deprecated-type` warning. `check --fix` leaves it alone, because the values themselves have a different shape.

#### Version a node and pin it

A graph that must keep an older behaviour of a project node (a brand derivative built on `pulse-volume`) pins it: `"module": "project.pulse-volume@2"`. A bare `project.pulse-volume` always means the current version, so graphs without pins load and save exactly as before.

- The definition's `version` (a positive integer, `version: 3`) is the current version of `nodes/<name>/`; a definition without one is version 1.
- An older version lives frozen in its own folder, `nodes/<name>@<N>/index.ts`: copy the folder before changing the node and raising `version`. If that copy declares a `version`, it must be N (`node/version-mismatch` otherwise).
- `<name>@N` resolves to `nodes/<name>@N/` when it exists, else to `nodes/<name>/` when that is version N. Anything else fails `check`, `run` and the Studio load with `node/missing-version`, listing the versions there are. A pin never falls back to another version.
- One graph can hold several versions side by side; each is its own module (`project.pulse-volume@2` and `project.pulse-volume` cook independently).

#### Brand derivatives

A derivative is a fork of a project graph that lives inside the project, keeps a link to its parent, and owns its own graph and nodes (`derivatives/ibm-quantum/` in commons).

- **The project root.** A graph's project is the nearest folder at or above it that holds `cascade.json`; with none, the graph's own folder. So a graph in any subfolder loads the project's `nodes/`, `lib/`, credentials and `.cascade-cache/`. Locks and ladders go in the project's `locks/` and `ladders/`. `cascade render` still writes `renders/` beside the graph.
- **`derivative.json`** marks the folder: `id` (default: the folder name), `name`, `parent` (required, `gradient-volumes@1`), `parentGraph` (the parent's graph, project-relative), `studioMode` (the name Studio shows, default `name`), `graph` (its own `.cascade` file in the folder, default `<id>.cascade`) and `libs` (lib pins, below). Other fields (`pins`, `looks`, `notes`) are kept and ignored. Studio lists a project's derivatives at `derivatives/<id>/` (`GET /api/derivatives`).
- **`nodes/` precedence.** A graph inside a derivative resolves `project.<name>` from the derivative's `nodes/` first, then the project's. For a pin (`project.gain@1`) the first layer that has that version wins, frozen folder or current; a derivative can override a core node by name without touching the core.
- **Lib pins.** A project library is `lib/<name>/`, imported by relative path. Its version is `lib/<name>/lib.json` `{ "version": 2 }` (1 without the file); an older version is frozen in `lib/<name>@N/`. An import into `lib/<name>@N/…` resolves to the frozen folder, else to `lib/<name>/` when it declares N, else fails naming the versions there are. A derivative's `"libs": { "pulse-stages": 1 }` applies that pin to the unpinned `lib/pulse-stages/…` imports of files in the derivative folder. The Studio compile, `cascade run` and both export builds apply the same rules.
- **Studio mode.** `cascade derivatives/ibm-quantum` opens Studio on the derivative's graph within the project. In a running Studio, `?derivative=<id>` opens it as its own variation: its graph (unless `?graph=` names another), node requests resolved from its `nodes/` first, and its parent linked in the corner. Node writes take the same param: saving an existing module writes the folder it resolves to (the file you opened), and a new module (`POST /api/nodes`, Extract) is created in the derivative's `nodes/`. Overriding a core node is still a deliberate copy into the derivative's `nodes/`. `cascade open` on a graph inside a derivative adds `derivative=<id>` itself.
- **Exports.** `cascade export` of a graph inside a derivative records it as `derivative` (id, name, `studioMode`, `parent`, `parentGraph`) in `export-manifest.json`, and `--studio` also in `frozen-studio.json`, where the page shows the mode badge (the parent is named, not linked: its graph is not in the export).
- **Symlinked graphs.** Saving a graph that is a symlink (CLI or Studio) writes through the link to its target, so a derivative graph linked elsewhere stays one file.

#### Prefer the vector types

Anything with an x and a y is **one** `vec2`, not two floats. `vec3` and `vec4` likewise, with `vec2i`, `vec3i` and `vec4i` for integer counts and pixel sizes. Positions, offsets, sizes, scales, resolutions and colours with alpha are single ports.

```ts
// Two props that are really one value
props: { offset_x: { type: 'float', default: 0 }, offset_y: { type: 'float', default: 0 } }

// One prop the type system understands
props: { offset: { type: 'vec2', default: [0, 0] } }
```

The reason is not tidiness. Two floats cannot connect to a `vec2` output, take two Inspector rows instead of one control, need two keyframes to animate one movement, and allow a graph to carry an x without its y. The type system knows what a `vec2` is; nothing tells it that `offset_x` and `offset_y` belong together.

Keep them separate only when the components differ in kind or in range — a `width` and a `depth` that mean different things are two props, not a `vec2`.

#### Bundle ports

When a node would fan out more than three or four outputs that travel together, export one `bundle` instead: a single port carrying named fields. Each field is any Cascade type; an image or cache entry travels as its reference (`ImageRef`, `AssetRef`), never its pixels.

```ts
// Producer: declares the fields it carries, and optionally a schema name.
outputs: {
  format: {
    kind: 'data', type: 'bundle', schema: 'format',
    fields: {
      size: 'vec2i',
      size_mm: 'vec2',
      dpi: { type: 'float', description: 'Resolution of the working canvas' },
      paper: 'string',
    },
  },
},
// in execute:
context.outputs.format.set({ size, size_mm, dpi, paper });
```

```ts
// Consumer: declares the fields it reads.
inputs: {
  format: { kind: 'data', type: 'bundle', schema: 'format', fields: ['size', 'paper'] },
},
// in execute:
const { size, paper } = context.inputs.format ?? {};
```

- **`fields` on an output** maps each field to its type. A producer may set only declared fields; a declared field may be left unset. Without `fields` the bundle is untyped and nothing can check it.
- **`fields` on an input** lists the fields the node reads. The node then sees only those, and Studio re-cooks it only when one of them changed: a change to `dpi` does not re-cook a consumer that reads `size` and `paper`. Without `fields` a consumer depends on the whole bundle. Field access is not tracked at run time, so declare the selection when the node is expensive.
- **`schema`** names the bundle's shape. Two named schemas must match to connect; a port without one takes any bundle.
- **Expressions** read a field of a wired bundle input with a dotted path: `ch("format.dpi")`, `chv("format.size_mm")`, `chs("format.paper")`. The path names an input on the same node, not another node's output, so the wire is the dependency and the producer always cooks first. `ch("/spread-format/format.dpi")` is refused by `cascade check`, which says which wire to add. A field read in an expression counts as a declared field for caching.
- **`cascade.core.Pick`** reads one field (`field` prop) for a node that wants a single value, and **`cascade.core.Pack`** builds a bundle from loose values, one name per input in its comma-separated `names` prop. Pick is cheap and its output only changes when the picked field does, so it is also how a node that cannot declare fields depends on one.
- **`cascade check`** reports a field that the producer does not declare, in a consumer's `fields`, in an expression, or on a Pick, with the nearest declared name: `dot-layer.radius reads unknown bundle field "dpu" — did you mean "dpi"?`.
- **Studio** draws a bundle as one port in the neutral wire colour. Hovering it lists every field with its type and current value, and the Inspector shows each field with its own control.

A bundle passed to a Python stage is an ordinary JSON object, so the worker receives a `dict`; reference fields arrive as their small JSON form, e.g. `args["format"]["preview"]["path"]`. A stage that returns a dict can be set straight onto a bundle output:

```ts
const result = await runStage('signals', { format: context.inputs.format });
context.outputs.signals.set(result as Record<string, unknown>);
```

```python
def signals(args):
    fmt = args["format"]            # a dict
    w, h = fmt["size"]
    return {"brightness": {"path": cache_png(...), "size": [w, h], ...}, "edge_count": 412}
```

### dynamic

A dynamic module declares its interface imperatively, inside `execute`, which runs once to discover the interface and again on every cook. There is no `definition` export; `runsOn` and `icon` are plain exports.

```ts
import { saveImage, cachePath } from 'cascade/io';

export const icon = 'Circle';        // a Lucide icon name
export const runsOn = 'portable';    // 'portable' | 'browser' | 'server'

export async function execute(node: any) {
  const size = node.param('size', 1024, { min: 16, max: 4096, step: 16, type: 'int' }).value;
  const input = node.in('value', 0, { type: 'float' }).value;
  const out = node.out('image', 'param', { type: 'image' });

  const canvas = new OffscreenCanvas(size, size);
  // ... draw ...
  const path = await saveImage(canvas, cachePath(node.id, '.png'));
  out.setValue({ path, size: [size, size], channels: 'rgb', depth: 'u8', space: 'srgb' });
}
```

`param()` is a method on the node the engine hands to `execute`, not an import. It is re-declared on every cook, so it never resets a value, an expression, or a keyframe someone set: reading `.value` gives the *resolved* value for the current frame, whichever of the three bindings is in force. The loader imports the module as real JavaScript, so top-level code does run at import time. Keep dynamic modules free of top-level effects and put interface declaration and cooking inside `execute`.

Prefer `new OffscreenCanvas(width, height)` to `document.createElement('canvas')` when both hosts can run the node; a definition-v1 node uses `cascade/image` (see "Draw an image in any host"). A portable declaration still requires output parity checks; installing Skia does not override a browser-only declaration. Use Python for libraries or tools that require a server. Measure transport, serialization, and cold-start costs; persistent workers can avoid repeated process/model startup.

Choose the narrowest execution locus:

- `portable` — deterministic TypeScript with host-neutral capabilities; usable in Node and browsers.
- `browser` — browser-only values or WebGL.
- `server` — filesystem, Python, shell, or other server-only work.

Capabilities are explicit:

```ts
export const definition = {
  apiVersion: 1,
  runsOn: 'server',
  capabilities: ['python'],
  inputs: { prompt: { kind: 'data', type: 'string', default: '' } },
  outputs: { result: { kind: 'data', type: 'object' } }
} as const satisfies NodeDefinition;
```

The runtime refuses unsupported host/capability combinations before executing the graph.

A node that declares no capability but `assets` is cached automatically beside the graph (`<graph>.cache`, `--no-cache` or `CASCADE_NO_CACHE=1` to skip) under a key built from its wires in order, props, seed, the files they name, its compiled code with every helper file it imports, the versions of the npm packages it imports and the Cascade version. A `cascade.core.Cache` node's key holds the same for every node before it. **Not tracked yet:** a file a node opens by path in its own code, and a package edited without a new version. After changing one of those, run `cascade cache clear` or cook with `--no-cache`; final renders always cook. A read-only Cache node errors once its key changes (an edit upstream, or a new Cascade): store its value again with `auto` or `rebuild`.

The cache sees through subnets: a node inside a subnet is cached like any other, and a subnet's `Input`, `Output` and the `Subnet` itself are keyed (an `Input` by the wire outside that feeds it) but never stored. Only `Feedback` and `Previous` cannot be cached, and neither can anything that reads them, inside a `Feedback` loop or from a trigger port; a node that names `runStage`, or whose output holds something an entry cannot store (a typed array), is cooked every run, and so is what reads it. Nothing is hashed for a node that cannot be cached, and a graph where nothing can be stored skips planning altogether, so such a graph pays no cache cost. A node whose readers are all cache hits does not cook either: `cascade run` with no `--node` or `--out-node` saves only unconsumed image outputs, so it skips these (`skipHitCones`), and the run trace and `--json` stages list only the nodes that cooked. Naming `--node` or `--out-node` cooks everything that could be asked for, as before.

Two stores, two switches. `<graph>.cache` is the per-node result cache, Cache nodes included: `--no-cache` and final renders neither read nor write it. `.cascade-cache/` is the project's working folder and is not that cache: the images a run passes between nodes (written behind, fast PNG), downloaded or generated media (`gen/`, upres masters), video and export files. `--no-cache` still writes there, because a run needs its own intermediates and a paid result must never be thrown away; it is safe to delete between runs, except for paid results you want to keep. A saved output (`--out`) is always encoded at the same PNG settings, computed or taken from the cache, so the two files are identical.

Declare what a node needs, so `cascade check` and the start of `cascade run` can refuse a graph that cannot run before any node cooks (codes in `doc/CLI_REFERENCE.md`, "Preflight"): `file: true` on a string prop that is a path the node reads (missing and outside-project paths are errors, an absolute path that exists is a warning); `requires: ['webgl2']` on a definition that draws with a WebGL2 context, which a headless run has not; `keys: ['GOOGLE_API_KEY|GEMINI_API_KEY']` for the environment variables, project `.env` or shared store entries a paid node spends (`A|B` means either). Props with `min` and `max` are checked as warnings only.

### Draw an image in any host

A node that draws, reads or writes an image uses `cascade/image`, and then one
body cooks in Studio, under `cascade run`/`render`/MCP, and in an exported
editor's worker. Declare `runsOn: 'portable'` and `capabilities: ['assets']`,
and import nothing host-specific: no `node:*`, no `@napi-rs/canvas`, no
`document`.

```ts
import type { NodeDefinition, NodeExecutionContext } from 'cascade/contracts';
import { readBytes, readImage, registerFont, surface, writeImage } from 'cascade/image';

export const definition = {
  apiVersion: 1,
  label: 'Poster',
  runsOn: 'portable',
  capabilities: ['assets'],
  inputs: { photo: { kind: 'data', type: 'image' } },
  outputs: { image: { kind: 'data', type: 'image' } },
  props: { title: { type: 'string', default: 'Hello' }, font: { type: 'string', default: 'assets/fonts/Display.otf' } },
} as const satisfies NodeDefinition;

export async function execute(context: NodeExecutionContext<typeof definition>) {
  const photo = await readImage(context, context.inputs.photo);          // an image input, asset or project path
  await registerFont('Display', await readBytes(context, context.props.font));
  const { canvas, context: g } = surface(photo.width, photo.height);     // OffscreenCanvas, CPU-backed 2D
  g.drawImage(photo, 0, 0);
  g.font = '96px Display';
  g.fillText(context.props.title, 40, 140);
  context.outputs.image.set(await writeImage(context, canvas, `${context.nodeId}.png`));
}
```

| | Browser (Studio, exported editor) | Headless (CLI, MCP) |
| --- | --- | --- |
| `createCanvas`, `surface` | the realm's `OffscreenCanvas` | Skia's, from `@napi-rs/canvas` |
| `decodeImage`, `readImage` | `createImageBitmap` | the pixels from memory while the run holds them, else Skia's decoder |
| `writeImage` | an in-memory generated asset | `.cascade-cache/<name>.<hash>.png`, pixels held in memory and the file written behind |
| `registerFont` | `FontFace` added to the page's or worker's font set | Skia's `GlobalFonts` |
| `readBytes` | shipped files only (`editor.assets`, literal asset props, frozen files) | any project file |

- The host chooses where a written image lands; never name a path or read an
  output file back by a path you built. `cachePath` and `saveImage` from
  `cascade/io` remain for dynamic nodes.
- `surface(w, h)` asks for a `willReadFrequently` context, which keeps Chrome
  on the same software Skia rasteriser the headless host uses. Expect the same
  image, not the same bytes: on commons `plotter-social` the paper, foil and
  wordmark match exactly and scanline marks differ at stroke edges (mean
  channel delta under 0.5 of 255 with the same fonts).
- A font only matches across hosts when both register the same bytes. A file
  that is not there (a licensed face the export never ships) should fall back
  to a named system face, not fail; read it with `readBytes` in a `try`.
- What has no browser form is refused, not imitated: no canvas in the realm,
  or `assets` not declared, throws a sentence saying which. A node that needs
  the filesystem, a network fetch or ffmpeg stays `runsOn: 'server'`; to put
  its output in an editor, freeze it (`cascade freeze <graph> <node> --fields
  path,size,channels,depth,space` ships the image file with the snapshot).

#### How an image travels between nodes

An `image` port carries an `ImageRef` (a path plus size, channels, depth and
space), never the pixels, so a value stays cheap to snapshot, hash, trace and
send to Python. What sits behind the path is the host's business, and the
headless host keeps it in memory:

- `writeImage` (and `saveImage` in `cascade/io`) hands the canvas to the host
  as `ImagePixels` (8-bit RGBA, sRGB, unpremultiplied, top row first: what
  `getImageData` returns and what a PNG decodes to) through the optional
  `assets.keepImage`. Under `cascade run`/`render` the host holds those pixels,
  names the file by their hash, and writes a lossless PNG at zlib level 1
  behind the run, off the main thread.
- `readImage` (and `loadBitmap`/`loadImage`) asks `assets.imagePixels` first
  and gets a canvas holding the pixels: no file read and no decode. The next
  node sees the same numbers a PNG round trip would give it.
- Anything that reads the path as a file gets a whole file: a Python stage
  call, `assets.read`, a run's end, `freeze`, `lock` and `ladder` all wait for
  the write behind, and so does every `runsOn: 'server'` node before it
  starts, since it may read an input with `node:fs`. A run's saved outputs
  (`--out`, `run --frames`, `render`) are encoded from the pixels at full
  compression, never copied from the level-1 intermediate.
- Hosts without `keepImage` (an exported editor, the web player, and Studio
  for project nodes) encode and store as before, so a node written against
  `readImage`/`writeImage` works unchanged in each. Studio gives `keepImage`
  to the built-in image library only: its images stay in the page under
  `.cascade-studio/…` paths, which `readImage`, `assets.read` and the Viewer
  all resolve, but which name no file a server stage could open.

On field-logo (12 canvas nodes at 1024²) this took a frame from 1,791 ms to
about 860 ms; most of what remains is the nodes' own pixel loops.

### GPU nodes today

A definition-v1 node may declare `capabilities: ['gpu']`. Studio and the optional
Dawn CLI host provide one shared `GPUDevice`, adapter identity and limits, plus
a cache scoped to each node instance for pipelines, samplers, and other
resources that outlive one cook. The host clears cached resources on host
disposal or device loss and requests a fresh device on a later cook.

The device is asked for with every limit the adapter allows, not WebGPU's
defaults: on an M3 Max that is 4 GiB per storage binding (default 128 MiB),
1,024 invocations per workgroup (256), 32 KiB of workgroup storage (16 KiB) and
10 storage buffers per stage (8). Read what you got from
`context.capabilities.gpu.limits` and size buffers and workgroups from it. A
node that cannot run below some limit declares it, and a smaller GPU then fails
before the cook with a sentence naming the limit:

```ts
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  capabilities: ['gpu'],
  gpuLimits: { maxStorageBufferBindingSize: 512 * 2 ** 20 },
  // ...
} as const;
```

`max*` limits are floors; `min*Alignment` limits are ceilings.

A node that can also do its work without a graphics card declares
`optionalCapabilities: ['gpu']` instead. `context.capabilities.gpu` is then
`undefined` when the host has no usable card, and that is never an error. Its
result is cached like any other node's, whichever way it was made, so both ways
must give the same result, near enough. Such a node cannot have texture ports or
`gpuLimits`: read `context.capabilities.gpu.limits` and go without the card when
they are too small.

Use `runsOn: 'portable'` for shared WebGPU code without browser APIs. With
`capabilities: ['gpu', 'assets']`, `renderTarget(context, w, h)` from
`cascade/gpu` gives a cached `rgba8unorm` texture (the GPU's `surface()`), and
`writeTexture(context, texture)` stores it and returns the image ref to set
on an `image` output (the GPU's `writeImage`). It reads the texture back, except
in Studio when only built-in image nodes, or none, are wired to the node: Studio
then keeps a copy on the GPU, the Viewer draws that, and the pixels are read when
something asks for them. `readTexture` remains for raw RGBA8 pixels. The same node runs in Studio (browser WebGPU) and headless
`cascade run` (Dawn); `cascade doctor` says whether Dawn found an adapter. See
[headless GPU rendering](HEADLESS_GPU.md) for CLI/agent commands, restrictions
and tests.

Do not keep a device or pipeline in module-level mutable state.

#### Texture wires

A portable node that declares `gpu` may have `texture` inputs and outputs. The
wire carries the live `GPUTexture` at full precision: no PNG, no readback.

```ts
import { outputTexture, TextureUsage } from 'cascade/gpu';

export const definition = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'],
  inputs: { source: { kind: 'data', type: 'texture' } },
  outputs: { color: { kind: 'data', type: 'texture' } },
} as const satisfies NodeDefinition;

export async function execute(context: NodeExecutionContext<typeof definition>) {
  const source = context.inputs.source; // { texture, width, height, layers, format } or undefined
  if (!source) return;
  const color = outputTexture(context, 'color', {
    width: source.width, height: source.height, format: 'rgba16float', usage: TextureUsage.STORAGE_BINDING,
  });
  // draw or compute from source.texture into color.texture, and submit before returning
  context.outputs.color.set(color);
}
```

- `outputTexture` takes `width`, `height`, `format` (default `rgba16float`), `layers`, `usage` (default a render
  target; every one can also be sampled and copied) and `mipLevelCount`. Its contents are undefined until written.
- The graph owns the textures. Never destroy one, and never write into an input. An input stays valid and unchanged
  until the cook ends; do not keep it for a later cook.
- A recook gives a new handle, so only what comes after an edit cooks again. Memory is reused when the spec matches.
- An unset texture output is `undefined` downstream. A bypassed node passes on its input texture: the one with the
  output's name, else the first connected.
- Every node cooks if the node asked for depends on it: there are no lazy inputs.
- A texture is never written to a disk cache or a scene file. After a device loss its maker cooks again.
- Studio's Viewer draws a texture output and follows every cook. Its bar picks the channel, the layer and the range:
  Auto (smallest to largest value) or 0 to 1. Hovering shows the stored values. RGB ignores alpha, and values are
  drawn as stored, with no colour conversion. An unset or 1 x 1 texture reads "This stage made nothing for the
  current settings".
- To save or send one to a node that reads images, end the chain in a node with an `image` output (`writeTexture`).

Some portable operations have genuinely useful browser and server
implementations. Keep one literal definition and one module ID; let the host's
registration load the implementation for its environment. Do not add an
`engine: browser | server` graph parameter or duplicate the node type. The two
executors are an implementation detail and must produce the same declared
types, coordinate conventions, metadata, and edge-case behavior. Lock that
contract with shared golden tests. Use a graph parameter only when the choice
changes the artistic result, cost, or model—not merely where equivalent work
runs.

## Use runtime-native core nodes

Core modules are reserved runtime registrations; do not create files for them
under `nodes/`:

| Module | Purpose |
| --- | --- |
| `cascade.core.Input` | Public root or subnet input |
| `cascade.core.Output` | Public root or subnet output |
| `cascade.core.Subnet` | Nested graph container |
| `cascade.core.Switch` | Select one variadic input by index |
| `cascade.core.Null` | Pass any value through unchanged while retaining downstream wiring |
| `cascade.core.Merge` | Collect variadic inputs into an array |
| `cascade.core.Select` | Select an array item, with optional wrapping |
| `cascade.core.Random` | Stable float in `[0, 1)` from explicit `seed` and `sample` integers |
| `cascade.core.Remap` | Scalar range mapping with optional `clamp` prop |

Use root Input and Output nodes as the graph's named, typed public API for headless hosts.
Keep implementation nodes behind that boundary so a server or custom frontend
does not depend on internal IDs. A child Input/Output node's index defines the
matching `input_N`/`output_N` port on its parent Subnet.

Portable nodes must not read ambient time or randomness. Time reaches a node as
an expression or a keyframe on a parameter, or through a root input; variation
comes from seeded `Random`.

`NODE_REFERENCE.md` carries the full declarations for these and for the
`cascade.geo.*` set, generated from the definitions, so the table above is a
summary rather than the source.

## Animate a parameter

A parameter holds up to three things, and they resolve in one order: a **keyframe channel** first, then an **expression**, then the stored **value**. A channel therefore overrides an expression without erasing it: empty the channel and the expression comes back.

Expressions use Houdini's variables:

| | |
| --- | --- |
| `$F` | frame, integer |
| `$FF` | frame, fractional |
| `$T` | seconds, zero on the first frame — `($FF - 1) / $FPS` |
| `$FPS` | rate |
| `ch("NODE/parm")`, `ch("./parm")` | read another parameter; `chs()` for a string, `chv()` for a vector |

The maths library is in scope bare, so `sin(x)` rather than `Math.sin(x)`, with `PI`, `TAU` and `E`. Note that **angles are radians**; `sind`, `cosd`, `tand`, `radians()` and `degrees()` are there for formulae carried over from Houdini. `fit`, `fit01`, `clamp`, `lerp`, `smooth`, `noise`, `random`, `padzero`, `opexist` and `opinput` are available too.

So "oscillate the angle" is `sin($T) * 40` in the `angle` parameter. There is no oscillator node and none is needed. Only `ch()`, `chs()` and `chv()` create a dependency, so a parameter that reads another one recooks when it changes.

Keyframes are set on a parameter in the Inspector: **alt-click** sets a key at the playhead, **ctrl-click** deletes the key on the current frame, **right-click** opens the Timeline focused on that channel, and the diamond beside the parameter toggles a key for anyone not using a modifier. Interpolation belongs to the key on the left of a segment and is `constant`, `linear`, or `smooth`. Smooth is the default: a Hermite curve with automatic tangents, flat at the first and last key. Outside the keyed range the channel holds its end values.

In the document, a channel sits in the node's `props` next to the value and the expression, and `interpolation` is omitted where it is the `smooth` default:

```json
"props": {
  "angle": {
    "value": 12,
    "expression": "sin($T) * 40",
    "channel": { "keys": [{ "frame": 1, "value": 0, "interpolation": "linear" }, { "frame": 48, "value": 360 }] }
  }
}
```

Definition-v1 parameter values belong under `props`: use a bare value for an
unbound parameter or the object form for an expression/channel. A leftover
`params` array is not read by the deterministic runtime and produces a
`runtime/stray-params` warning. Playback settings, frame range, and loop belong
to the Timeline panel and are not saved with the document.

## Run a coding agent in the project

Studio can run a coding agent in the project directory, editing the same `nodes/` and `.cascade` files the open graph came from. The document is saved before the prompt is sent, and a watcher reloads the graph in place when the agent rewrites it, so nothing needs a page reload. Studio declines that reload while there are unsaved edits rather than choosing a winner.

The project decides what may be launched, in `cascade.json`, using the same `commands` allowlist as shell aliases. A scaffolded project ships without one, so nothing is launchable until it is added:

```json
{
  "name": "My Artwork",
  "commands": { "claude": "claude" },
  "agent": { "claude": { "args": ["--permission-mode", "acceptEdits"] } }
}
```

An alias maps to an absolute path, a `~`-relative path, or a bare name on `PATH`; project-relative paths are refused. `agent.<alias>.args` adds fixed flags. `claude` defaults to `--permission-mode acceptEdits`, and an explicit empty array launches it bare. The routes are only available on loopback or in an explicitly enabled trusted-host session.

The run belongs to the server rather than the browser: closing the tab leaves the agent working, and reopening the panel replays the buffered transcript and rejoins the stream. Node and parameter names are drag sources carrying their expression address, `TRANSFORM` for a node and `TRANSFORM/tx` for its parameter, so a path can be dragged into the console instead of retyped.

## Integrate external services and AI

Cascade does not embed model providers or a generic `ai` capability. Provider
SDKs, credentials, model names, retries, and response normalization belong to
the project that uses them. This keeps graph/runtime contracts stable while
services evolve.

Keep the node definition provider-neutral and deterministic. For example, a
server node can invoke a project-owned Python operation and expose the result as
a normal image:

```ts
import type {
  ImageRef,
  NodeDefinition,
  NodeExecutionContext
} from 'cascade/contracts';

export const definition = {
  apiVersion: 1,
  label: 'Generate Image',
  runsOn: 'server',
  capabilities: ['python'],
  inputs: {
    prompt: { kind: 'data', type: 'string', default: '' }
  },
  outputs: {
    image: { kind: 'data', type: 'image' }
  }
} as const satisfies NodeDefinition;

export async function execute(
  context: NodeExecutionContext<typeof definition>
) {
  const image = await context.capabilities.python.invoke(
    { operation: 'generate_image', input: { prompt: context.inputs.prompt } },
    { signal: context.signal, progress: context.progress }
  );
  if (!image || typeof image !== 'object' || !('path' in image)) {
    throw new Error('generate_image did not return an ImageRef');
  }
  context.outputs.image.set(image as ImageRef);
}
```

Choose the path that matches the host:

- Studio/browser: use the compiler-injected `cascade/net` proxy with a declared
  project credential and exact remote-host allowlist.
- Cascade's server host: use configured Python operations or an allowlisted
  `cascade/shell` command.
- Standalone headless embedding: inject the declared capability from the host,
  or supply an application-owned server bridge that keeps credentials and
  remote I/O outside the neutral runtime.

Return `ImageRef`, `AssetRef`, or another ordinary Cascade type. Downstream
nodes should not need to know which service produced the value.

### Project Python stages

Dynamic compatibility nodes call project-owned Python through `cascade/stage`.
Declare the dispatcher once in `cascade.json`:

```json
{
  "exec": {
    "stages": {
      "entrypoint": "runtime/node_cli.py",
      "python": "python3"
    }
  }
}
```

Cascade starts the dispatcher as `node_cli.py --stage <name> --args -` and sends
the JSON argument object on stdin. Reading stdin avoids operating-system command
line limits for geometry and other large structured values. The dispatcher must
write its JSON result as its final stdout line; diagnostics belong on stderr.
It may also accept inline JSON after `--args` for manual compatibility. Projects
with expensive imports may additionally declare a newline-delimited JSON
`worker`; Cascade keeps that process warm and correlates requests by `id`.

Cascade sends the worker one request at a time. When a newer edit supersedes a
running stage, Cascade withdraws it: a queued request is never sent, and the
one in flight gets `SIGINT`. A worker that catches `KeyboardInterrupt` around a
request should answer `{"id": <id>, "ok": false, "cancelled": true}` and keep
serving, so warm models survive a scrub; it should also ignore an interrupt
that arrives between requests. A worker that does not handle it exits and is
respawned on the next call, and one that has not answered within three seconds
is killed. Whatever a cancelled request returns is discarded. Write cache
entries atomically (temp file plus rename), since a stage can now be
interrupted part-way. Nodes can pass `{ signal }` as `runStage`'s third
argument; without it the signal of the cook in flight is used.

#### Stage code, cache keys and the run trace

Cascade keys every stage call on four things: the stage code (a hash of every
`.py` file under `exec.stages.sources`), the arguments with each input file
replaced by a hash of its bytes, those input hashes, and the Cascade version.
The key and the cache state are reported on every call, hit or miss: in the
server log (`[stage] ink: miss (no entry) key 3f2a… code 99dad29d… 1204 ms`),
in `cascade run --json` under `stages`, and in the run trace.

```json
{
  "exec": {
    "stages": {
      "entrypoint": "runtime/node_cli.py",
      "worker": "runtime/worker.py",
      "sources": ["runtime", "src", "shared/bridge"],
      "cache": { "exclude": ["plot-status"], "outputs": ["out", "svg_out"] }
    }
  }
}
```

- `sources` lists the files and folders whose `.py` files are the stage code.
  Without it: the folders of the entrypoint and the worker, plus `src/`. A
  symlinked folder (such as `shared/`) is followed only when it is listed.
- The warm worker fingerprints those sources when it starts and again before
  every request, and restarts first when they changed, so an edited stage never
  keeps running its old code in a live Studio. Its bytecode cache is keyed by
  the code hash, because Python accepts a `.pyc` whose source kept its size
  within the same second.
- `workers` (headless runs only) is how many warm workers `cascade run` keeps
  for the project, and so how many Python stage calls run at once: sibling
  stage calls in one frame (the morph's four renders) run side by side. Default
  2–4, one per four cores and per 8 GB of memory; `CASCADE_STAGE_WORKERS`
  overrides it, and `cascade render` workers keep one each. A second worker
  starts only when a call finds the first busy. Nodes still start in the
  graph's order, so the run trace lists them the same way every run; a stage
  that writes a fixed path shared with another node is the one thing this can
  break, and `"workers": 1` turns it off.
- **CPU lanes** (headless runs). Independent nodes cook at the same time on up to
  `min(8, cpus - 1)` lanes, with or without warm Python workers;
  `CASCADE_CPU_LANES` (an integer of 1 or more) sets it, and 1 cooks one node at
  a time as before. Work that is async (libvips, ffmpeg, Python, files) overlaps;
  a synchronous pure-JS node holds the main thread, so a graph of those does not
  speed up unless the node is a band kernel (next entry; Noise is). Python stage calls are still limited to the warm pool
  (`workers`; one at a time without a worker). In the run trace each node's `ms`
  is its own wall time, so overlapping nodes add up to more than the run's `ms`;
  `frameMs` is the wall clock. A `cascade render` worker keeps one lane.
- **Band kernels** (headless runs; built-in nodes). A pure pixel loop (capabilities
  `assets` at most, no `runStage`) can run on `worker_threads` instead of the main
  thread. The node writes the loop as a `BandKernel` in a module of its own, a
  function from `{ props, width, height, y0, y1 }` to the 8-bit RGBA of rows
  `y0..y1` (`packages/runtime/src/kernels/types.ts`; first user
  `builtins/image/noiseKernel.ts`), describes it with
  `bandKernel(siblingModule(import.meta.url, "<file>"), "<export>", fn)` and calls
  `runBandKernel({ kernel, props, width, height, signal })` from `execute`
  (`kernels/pool.ts`). The pool splits the image into one row band per worker,
  runs them in parallel across all nodes cooking (a shared queue, so eight Noise
  nodes and one big one both use every worker), and joins the bands in order, so
  one node speeds up too. The kernel must be pure (no clock, random, I/O or state
  kept between calls): the bytes are identical on the calling thread, on one
  worker and on eight, and `tests/noise-kernel.test.ts` is the pattern for a
  golden. Workers: `CASCADE_KERNEL_WORKERS`, else the CPU lanes, else
  `min(8, cpus - 1)`; fewer than 2 (or `CASCADE_CPU_LANES=1`, a `cascade render`
  worker) runs on the calling thread, as does an image under 1 MP, Studio and
  the browser (no Worker path there yet). A kernel error comes back as the node's
  error; workers do not keep the process alive. In the CLI build the worker and
  each kernel module are entries in `scripts/build-cli.mjs` (flat beside
  `index.js`); in the runtime package they are the compiled `.js` files, and a
  kernel module that is not found beside the code runs on the calling thread.
  Round 5: one 8 MP Noise cooks in about 0.15 s (1.3 s before: 0.7 s from the
  faster loop alone, the rest from the bands); the 8-branch Noise, Blur,
  Vignette graph in 2.7 s (13 s).
- **`ioBound` nodes** (headless runs). A node definition may set
  `ioBound: true` ("this cook waits on the network, not the CPU"; `cascade.gen.Model`
  does). These nodes are counted against their own lane limit, 8 by default and
  `CASCADE_IO_LANES` (an integer of 1 or more) to change it, not against the
  CPU lanes above, so independent hosted-model calls overlap even with
  `"workers": 1`. While any are cooking, the warm worker pool is widened to
  `max(workers, ioLanes)` so the Python side does not queue them behind one
  process; it narrows again afterwards. Scheduling only: nodes still start in
  graph order, the run trace lists them in the same order, and cache keys do not
  change. A node that cooks alone (GPU, trigger ports, feedback) ignores the
  flag. Library nodes (fal video, nano banana, Magnific, Topaz) opt in by setting
  the same field in their definition. Runtime option: `createRuntime({ ioLanes })`;
  unset, `ioBound` nodes share `concurrency`.
- `cache` controls Cascade's own result cache. A stored result is served only
  while every file it names still has the bytes it had, so a stage that writes
  a fixed path and was re-run with other inputs misses rather than serving the
  overwritten file. See "The stage cache default" below.

#### The stage cache default

Since 6 Nov 2026 the cache is **on by default for the calls a node's cook
makes**, and off for everything else. A node is a pure function of its inputs,
so a stage it calls through `runStage` from `cascade/stage` is treated as pure:
same stage code, same arguments, same input file bytes, same answer. A second
identical cook is served from `.cascade/cache/stages/` without starting Python
at all; on `cloud-plots/relief.cascade` that takes a re-cook from about 4.2 s
to 0.45 s. A call from a panel (`api.runStage`) or a hand-rolled
`fetch('/api/exec')` is an action — `plot-start`, `plot-status` — and is not
cached unless you say so.

What is not pure, and must be opted out:

- a stage whose answer changes under an identical call: it reads the clock,
  draws fresh randomness, queries a device or a job's progress, or calls a
  network service whose answer you want fresh each time;
- a stage that reads a file its arguments do not name (a config file, a folder
  it scans, a model downloaded on the side). Only files named in the arguments
  are hashed into the key, so an edit to an unnamed file is invisible;
- a stage whose purpose is a side effect (copying to a named place, posting
  somewhere). A result whose named files still have their bytes is served, so
  a copy that already happened is not repeated; when the effect must happen
  every time, opt the stage out.

How to opt out:

```json
"cache": { "exclude": ["plot-status", "camera-grab"], "outputs": ["out", "svg_out"] }
```

| Declaration | What is cached |
|---|---|
| absent | calls from node cooks, except `exclude` (none) |
| `{ "exclude": [...], "outputs": [...] }` | calls from node cooks, except the named stages |
| `{ "scope": "all", ... }` or `true` | every call, panel actions included, except `exclude` |
| `false` or `{ "enabled": false }` | nothing |

`outputs` names the arguments that are files a stage writes; they are kept out
of the input hashes. A top-level `out` argument is always one, declared or not
(since 2026-12-16: hashed as an input, the file a stage had just written made
its second identical cook a miss). A hit still needs every output file to have
the bytes it had when the result was stored.

`CASCADE_STAGE_CACHE=off` in the environment still turns it off for one
process (`cascade parity` sets it). `--no-cache` does not: it skips the
per-node `<graph>.cache` only, so a "cold" run still serves stage hits; pass
`CASCADE_STAGE_CACHE=off` as well to rerun the Python. Every call's trace says what happened and
why: `hit`, `miss (no entry)`, `off (excluded)`, `off (not a cook call)`,
`off (not enabled)`. A project that keeps its own Python-side cache can keep
it; Cascade's sits in front, and on a hit the project's code is not called.
- A request carries `"cascade": {"key", "code", "cache"}` beside `args` (the
  worker), or `CASCADE_STAGE_ENVELOPE` in the environment (one-shot). A
  project that keeps its own cache should stand aside when `cache` is `"off"`,
  which `cascade parity` sets, and may answer `"cache": "hit" | "miss"` beside
  `result` so the trace shows its state too.

## Work with `.cascade` files

A graph document stores authored elements separately from runtime state. Nodes and annotations remain flat even inside subnets:

```json
{
  "nodes": [
    { "id": "process", "module": "cascade.core.Subnet", "position": [400, 200] },
    { "id": "multiply", "module": "project.Multiply", "parent": "process", "position": [80, 60] }
  ],
  "annotations": [],
  "connections": []
}
```

`parent` is omitted at the root. Child positions are relative to their parent. IDs are globally unique, and connections refer to element/port identities. When changing structure, load and validate the whole candidate before replacing the live graph.

## Run without Studio

Use the CLI for automation and CI:

```bash
cascade validate index.cascade
cascade check index.cascade
cascade inspect index.cascade
cascade run index.cascade
```

`cascade check` reads definition-v1 modules statically; `cascade validate` checks the document, hierarchy and connections. Neither renders anything, so a green read proves the graph loads and not that it draws. Check a change by running it.

Render frames offline with the same command:

```bash
cascade run index.cascade --frames 1-100
cascade run index.cascade --frames 1-100x2 --fps 25 --out frames
cascade run index.cascade --frames 42 --entry-node logo-1024
```

Every run writes a trace to `.cascade/runs/<time>-<graph>.json` (the last 200
are kept): each node that cooked, its time, and every stage call it made with
the key and cache state. `--verbose` prints the stage lines as they happen, and
`--json` prints the status, the seed, the trace path and the stage calls.

`--frames` takes a range, a stepped range, or a single frame, and refuses a range it cannot parse rather than repairing it. Files are written as `<out>/<node id>.<frame>.<ext>`, zero-padded to at least four digits, into `renders/` unless `--out` says otherwise. One rule whether the graph has one output or three. Every image output with nothing connected downstream is saved, or the outputs of `--entry-node` when one is named. Cascade stops at the image sequence; a directory of numbered frames is what an encoder takes.

Offline, drawing goes through Skia: the optional `@napi-rs/canvas` supplies `OffscreenCanvas`, `Image`, `Path2D` and the rest as globals in the Node process, deliberately not `document`, because that is how a node tells which host it is in. This is why a node that draws on an `OffscreenCanvas` needs no second implementation for headless runs, and why the built-in `cascade.image.*` nodes render under `cascade run` as well as in Studio. A graph that draws nothing runs without the renderer installed.

`--frames` renders both homogeneous graph forms. An all-definition-v1 graph
runs once per requested frame through the deterministic runtime, which resolves
expressions and channels from the explicit frame and fps. An all-dynamic graph
uses the compatibility frame renderer. A mixed graph is rejected rather than
silently choosing one engine.

Applications can use `createRuntime()` from `cascade/runtime` directly. Register node modules and host capabilities, load the graph, mutate inputs or presets, run or trigger it, read outputs, then dispose it. This path loads no Svelte or Studio code and works in a backend service or a custom browser application.

Server and browser hosts are deliberately explicit. A graph that uses Python or shell stages belongs on the server or behind an application-defined bridge; the runtime does not silently move computation between environments.

For a browser-only deployment, build a static player:

```bash
cascade build index.cascade --out web-player --asset assets/source.svg
```

The output directory must be new. Serve it over HTTP(S), open `index.html`, or
embed `player.html` in an iframe. `embed.js` supplies same-origin playback,
parameter and output controls. Only explicitly included files and literal typed
asset/image references are copied; server capabilities are rejected, not proxied.
See [Web player](WEB_PLAYER.md) for the full deployment and asset contract.

The Studio single-HTML/folder exporter is separate from this player. It currently
serializes a compatibility graph into its own small browser runtime, so it does
not preserve every node, capability, or runtime behavior. Use it only after
testing the exported artifact for the particular graph. Prefer `cascade build`
for definition-v1 browser graphs, or embed `cascade/runtime` directly when an
application needs custom capabilities and presentation.

## Seeds and parity

A graph has one `seed` (an unsigned 32-bit integer, 0 when absent) and each
node gets `context.seed`, derived from it and the node id, plus
`context.random()`, a stream seeded with it that restarts at every cook. Both
hosts derive them the same way, so a node that draws with `context.random`
draws the same thing headless and in Studio. `Math.random` cannot be
reproduced by any host; pass `context.seed` on to a Python stage instead of
seeding there from the clock. `cascade run --seed N` cooks with another seed
without editing the file.

```bash
cascade parity index.cascade                 # every node
cascade parity index.cascade --node ink      # one node and what feeds it
cascade parity index.cascade --tolerance 2 --json
```

`parity` cooks three times with every cache off: headless, headless again, and
through Studio's own executor (the compatibility graph and its definition
adapter) run headlessly with the same Dawn GPU and project capabilities. It
prints one row per node output with both comparisons side by side (`same`,
`within tolerance`, or the difference: pixels and the largest channel delta
for an image, both values for a number) and exits 1 when anything differs, an
output is missing on one side, or a cook fails. `--json` exits the same way and
still prints the whole report.
See [Headless GPU](HEADLESS_GPU.md#determinism) for what makes a GPU stage
repeatable.

## Verify a project

Before committing a custom node or graph:

1. Type-check the project with its normal TypeScript command.
2. Run `cascade validate <graph>`, and `cascade check <graph>` for a definition-v1 project, to check the document plus static definitions, types, hierarchy, and connections without rendering.
3. Run the graph headlessly when its capabilities are available. This is the step that catches a document that loads, reports its nodes, and draws nothing. The characteristic failure here is silent, so a static pass alone proves little.
4. Open Studio only for visual inspection or authoring that benefits from the graph UI.

Dynamic modules are not deprecated and 0.3.0 stopped calling them legacy. The
two styles are cooked by different CLI engines, while Studio currently adapts
both through its compatibility controller. Prefer definition-v1 for new work
because it provides static inspection, `cascade check`, and the neutral runtime.
Keep an existing dynamic node when its current compatibility-only APIs are
still required, and keep CLI graphs homogeneous until mixed execution exists.
