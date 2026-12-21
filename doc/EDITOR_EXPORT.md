# Shareable editors

`cascade export` turns a graph into a small static website: a viewer, the
parameters you chose to publish, presets, scene files and export buttons. Send
the link to someone and they can change your scene, make new ones and send them
back, without Studio, an account or a server.

Overlays, selection and transform handles in the viewer: [Viewport hook](VIEWPORT_HOOK.md).

## The boundary: what leaves the project

An export is an allowlist. Read this before sharing anything.

- **Only the selected subgraph ships.** That is the nodes your published
  outputs and parameters depend on. Every other node, all annotations and
  comments, and the graph's metadata stay home. `--plan` lists both sides.
- **Only selected assets ship.** These are the files in `editor.assets`, the
  literal files a shipped prop points at, and the files of frozen snapshots.
  Nothing else is copied: not the project directory, `.cascade-cache`,
  credentials or Python environments.
- **Live data sources never ship.** A node that reads a private archive, a CLI, a
  cache, body data, the filesystem or a network is live. That means a
  `runsOn: 'server'` node, a node declaring `files`, `python` or `shell`, or a
  node declaring `source: 'live'`. Freeze it with `cascade freeze` into a
  snapshot of exactly the fields you name (one photo and a title, say). The
  export ships the snapshot in place of the node and drops everything upstream.
  If a live source is still wired in, the export fails and names it.
- **Personal fields are flagged.** Field names that look like notes,
  transcripts, calendar, body or health data, locations or contacts are marked
  PERSONAL in the plan, and so is any field you pass to `--personal`. Nothing is
  frozen unless you name it, so the default is the minimum.
- **Licensed, hidden and ignored files are refused.** These are anything under
  a `licensed/` directory, dotfiles such as `.env`, and anything git ignores.
  Licensed fonts are dropped into the editor by the person using it. They are
  read in their browser and never uploaded or bundled.
- **The built site is scanned before it is written.** The export stops if the
  site contains Turso/libSQL URLs, tokens, API keys, private keys, JWTs,
  `/Users/…`, `/home/…` or `~/` paths, your home directory, the value of any
  secret-looking environment variable or project `.env` entry, or anything a
  pattern in the project's cascade.json `"privatePatterns"` matches (regular
  expressions, case-insensitive; list a private backend's hosts and API paths
  there).
- **The site makes no external calls.** It has no analytics. Its
  `vercel.json` sets a Content Security Policy that only allows its own
  origin, and it is marked noindex.
- **Scenes carry values, not project data.** A scene holds published parameter
  values and the files the person dropped. A file parameter marked
  `embed: "never"` (a licensed font) records only its name, size and SHA-256.

Every export writes `export-manifest.json`, listing each file, its size and
its source, each frozen field, and every PERSONAL flag. `cascade export --plan`
prints the same manifest without building anything.

## Make a graph shareable in 5 steps

1. **Publish the parameters** someone else may change:

   ```sh
   cascade publish index.cascade spec.capMm --label "Cap height" --group Type --min 3 --max 60 --unit mm
   ```

   This adds an entry to the graph's `editor.parameters`. In Studio, the
   `share` toggle beside a parameter in the Inspector does the same, with
   label, group and range fields. You can also edit the JSON directly (see the
   format below).

2. **Declare the outputs.** Add them to `editor.outputs`: one with `view: true`
   is shown in the viewer, and each one gets an export button (`png`, `svg`,
   `json` or `text`). Name the parameters that belong beside a button (dpi,
   ground) in its `parameters`.

3. **Freeze any live source** on the published path. Name exactly the fields to
   keep:

   ```sh
   cascade freeze index.cascade moment --output moment --fields photos[0],instant --personal instant
   ```

   This writes `frozen/moment.json` plus any files those fields refer to.
   Review them and commit them.

4. **Review the plan.** Check the nodes, files and PERSONAL flags:

   ```sh
   cascade export index.cascade --plan
   ```

5. **Build, and deploy if you want to:**

   ```sh
   cascade export index.cascade --out export/site
   cascade export index.cascade --out export/site --deploy vercel --project my-editor --scope field-io
   ```

   `--out` replaces only a previous export. `--deploy vercel` links in a scratch
   directory, so no `.env.local` can land in the site. It deploys to
   production, then checks that an anonymous request to
   `https://<project>.vercel.app` is refused. If it is not, it says to turn on
   Vercel Authentication. Add `--public` when the editor is meant to be open to
   anyone: a readable site is then reported as intended instead of failing.

## Share as a link

`cascade share` is the one step from a graph to a URL for the team:

```sh
cascade share plotter-social.cascade               # https://cascade-plotter-social.vercel.app
cascade share renders/shelf --name commons-shelf   # any static directory with an index.html
```

It exports the editor into a scratch directory with the same allowlist and
leak scan as `cascade export` (a directory is copied without dotfiles or
`licensed/` and scanned the same way), deploys it to production in the Vercel
project `cascade-<slug>` (team `field-io`, `--scope` for another), and prints
the project's production URL. The slug is `--name`, else the editor id or the
directory name. `--json` gives `data.url`, `data.deployment` and `data.shares`.

Each share is recorded in the project's `shares.json` (the directory holding
the graph, or the nearest `cascade.json` above a shared directory), one entry
per source with its `name`, `project`, `url` and `sharedAt`. Sharing again
replaces the entry and redeploys to the same URL.

A share is public: that is what a link someone can open is. The export
boundary above is the gate, so review `cascade export --plan` first.
`--protected` instead requires Vercel Authentication on the project, as
`cascade export --deploy vercel` does without `--public`.

## Export as Studio, and Open Studio

`cascade export <graph> --studio --out <dir>` builds the Studio page itself,
frozen to Editor mode, with the same allowlist and leak scan. Server calls are
answered from the export, so it runs from any static host.
A graph's own `editor.panel` ships with it when its module is
`panels/<name>/index.ts`, the only place Studio loads panels from; other panels
in the project never ship, and any other module path prints a warning instead.
This is a Studio project panel (`mount(element, api)` with `getParam` and
`setParam`); `runStage` and project media need a server and fail in the export.
It sits under the parameters at the height its content needs, up to half the
column; with `"placement": "replace"` the generated rows go and it may take
three quarters. Editor mode opens on the output marked `view`, whatever was
selected or locked in Studio, and Studio's selection and lock return with it.

The page opens on Editor mode unless `--mode gallery|editor|studio` names
another; `?mode=gallery`, `?mode=editor` or `?mode=studio` in the address
overrides it on any `--studio` export (Studio mode is read-only there).

```sh
cascade export pulse-volume.cascade --studio --out site --base /volumes/ --mode gallery
```

- **Gallery** is a grid of the graph's presets drawn over Editor mode.
  Tapping one applies it, as its chip would, and opens Editor mode on it;
  the Editor button opens Editor mode as it is, and View > Gallery in
  Editor mode comes back to the grid. When a published parameter
  `appliesPresets` and its options have a `group`, the grid follows those
  groups; presets it does not choose follow under More.
- **Tiers.** A preset declared core (`"pinned": true`, `"tier": "core"`
  or `"status": "core"`, the field a commons look carries) is drawn first,
  as a large tile, in declared order. Every other preset follows in a
  smaller grid labelled Experiments, grouped as above. `"tier":
  "experiment"` is the same as leaving the field out. A graph with no core
  preset draws exactly as before.
- With `--mode gallery` the export cooks each preset headless (as `cascade
  run` does, so a GPU graph needs Dawn) and writes a 480 px JPEG of the view
  output to `gallery/`. A preset that does not cook prints a warning and
  shows its name only. Opened by `?mode=gallery` on an export built with
  another mode, the Gallery shows names only.
- Browsing needs no sign-in. Saving still goes through `editor.storage`;
  an account-backed adapter (FIELD sign-in) is not part of the export yet.

To serve the `--studio` site under a subpath instead of the root of its host,
add `--base`:

```sh
cascade export pulse-volume.cascade --studio --out site --base /volumes/
```

- `--base` takes a plain path (`volumes`, `/volumes` and `/volumes/` are the
  same). It moves every root-absolute `/assets/` address in the page, the
  scripts and the style sheet under that path: script and style tags, lazy
  chunks, workers, fonts. The export stops, writing nothing, if one is left
  over or the build's preload helper has a shape it does not know.
- Serve the folder at `<base>` with a trailing slash (or redirect `/volumes`
  to `/volumes/`): the page finds `frozen-studio.json` next to itself.
- The `--studio` export writes no `vercel.json`, no `X-Robots-Tag` and no
  robots meta: indexing is whatever the host sends. (The plain editor export
  writes `noindex` both ways.)

Such an export can hand its session to a running Studio and take it back:

```sh
cascade . --editor-origin https://pulse.field.io                  # the Studio
cascade export plotter.cascade --studio --out site \
  --studio-url https://kuro.example.ts.net:8444                   # the export
```

- `--studio-url` (or `editor.studio.url` in the graph; the flag wins) names
  the Studio as a bare `http(s)://host:port` origin, with no path, query or
  credentials. It ships with the export, so it is public.
- On load the export asks `<studio>/api/session/probe`. View › Open Studio
  appears only when the Studio answers within 1.5 s and accepts this page's
  origin. A static export with no Studio shows no link.
- Open Studio sends the session (published values, the preset or stored
  version, parameter cameras and their bookmarks, up to 50 undo steps) to
  the Studio server and opens the graph there. In that Studio, View › Back to
  Editor sends it back the same way.
- The Studio server keeps a session in memory for 5 minutes under a random
  id, hands it out once, holds at most 16 and accepts up to 4 MB. CORS answers
  only Studio's own origin and the exact origins given with
  `--editor-origin` (repeatable, never a wildcard). An editor origin reaches
  `/api/session` and nothing else.
- Arriving on another editor id changes nothing. Arriving on a changed graph
  version applies the values that still match and drops the undo steps, with
  a warning.

The snapshot format is `EditorSessionSnapshot` in
`packages/contracts/src/editorSession.ts`.

## The `editor` section

It sits beside `nodes` in the `.cascade` file. The runtime ignores it, and
Studio keeps it verbatim when it saves. The types are in
`packages/contracts/src/editor.ts`.

```json
"editor": {
  "id": "cloud-type",
  "title": "Cloud Type",
  "groups": ["Input", "Focus", "Export"],
  "parameters": [
    { "id": "text", "node": "type-set", "prop": "text", "label": "Text", "group": "Input", "control": "textarea" },
    { "id": "font", "node": "type-set", "prop": "font", "control": "file", "accept": [".otf", ".ttf"], "embed": "never",
      "help": "Drop your licensed font. It stays in your browser." },
    { "id": "angle", "node": "focus", "prop": "angle", "control": "slider", "min": -90, "max": 90, "unit": "°",
      "visibleWhen": { "param": "field", "equals": "tilt" } },
    { "id": "seed", "node": "spec", "prop": "seed", "control": "seed" }
  ],
  "outputs": [
    { "id": "preview", "node": "preview-svg", "port": "svg", "format": "svg", "view": true },
    { "id": "png", "node": "png", "port": "image", "format": "png", "parameters": ["dpi", "pngGround"] }
  ],
  "presets": [
    { "id": "soft", "label": "Soft", "values": { "strength": 1 }, "keep": ["colour", "font"] }
  ],
  "assets": ["assets/fonts/InterDisplay-Medium.otf"],
  "fonts": [{ "family": "DM Mono", "file": "assets/fonts/DMMono-Regular.woff2", "license": "OFL-1.1", "weight": 400 }],
  "freeze": [{ "node": "moment", "output": "moment", "snapshot": "frozen/moment.json" }],
  "panel": { "module": "editor/panel.ts", "placement": "extend" },
  "inspect": true,
  "playback": { "fps": 25, "frames": 100 }
}
```

`fonts` ships open-licensed fonts with the site and loads them in the page
(`@font-face`) and in the engine worker (`FontFace`), so a panel or a canvas
that names the family draws with it. Each entry must say `"license": "OFL-1.1"`;
anything else, or a file under `licensed/`, is refused.

- **Parameter `id`** is the key a scene uses. It survives renaming the node
  or the prop, so keep it stable.
- **`control`** is one of `number`, `slider`, `int`, `bool`, `select`
  (`options`, bare or `{ value, label }`), `text`, `textarea`, `color`, `file`
  (`accept`, `embed`), `seed` (with a Reroll button) and `vec2`. If omitted,
  it comes from the prop's type.
- **`visibleWhen`** takes `{ param, equals | in | not }`, or a list of them
  that must all hold.
- **Presets** set the values they name and reset everything else to the graph's
  value, except the ids listed in `keep`. The editor also offers "Graph
  defaults". An optional `pinned: true`, `tier: "core" | "experiment"` or
  `status: "core" | "experiment"` places a preset in the Gallery's tiers
  (see Gallery above); it changes nothing else.
- **`panel`** is optional project code for the editor. It exports
  `mount(target, api)` and may return a disposer. The `api` has `get`, `set`,
  `values`, `subscribe` and `output`. A Svelte component works if the project
  has `svelte` installed, because the export compiles `.svelte` imports with
  the project's own compiler. `replace` hides the generated parameters.
- **Inspect** shows every stage and each of its outputs, read-only: geometry
  drawn, images and SVG shown, and anything else as JSON.
- **`peek`** lists the parameter ids a phone keeps in reach at the bottom
  sheet's lowest snap point, such as `["text", "seed"]`. By default these are
  the first text and seed parameters.
- **`draft`** sets values that are cooked while someone drags a slider on a
  phone, such as `{ "density": 0.5 }`. The preview is quicker during the drag,
  and the real values cook again on release. Draft values never reach a scene
  or an export.
- **`playback`** adds a Play/Pause button for a graph that animates over
  frames, such as `{ "fps": 25, "frames": 100 }`. Playing steps the same frame
  as `cascade run --frames 1-<frames>`, at `fps`, and loops back to 1. The run
  gets `fps` as well, so `$T` matches `cascade run --fps`. If a frame is still
  cooking when the next one is due, the frames in between are skipped, so a
  slow graph plays at the speed it can cook. The editor opens paused on frame 1.
  Pausing keeps the current frame, and parameter edits and exports cook at
  that frame. `fps` must be a positive number and `frames` a positive whole
  number. Without `playback`, the editor shows one frame and has no transport.
  Editor mode in Studio, and a `--studio` export, show the timeline's transport and
  ruler under the viewer with this range and rate, unless the graph saves its own
  `timeline`.

### Rows: conditions, groups and inheritance

- **`visibleWhen`** also compares with `ne`, `gt`, `gte`, `lt`, `lte` (numbers
  only), and `any` needs one entry to hold; a list inside `any` must hold in full:
  `{ "any": [{ "param": "fog", "gt": 0 }, [{ "param": "a", "equals": 1 }, { "param": "b", "ne": 2 }]] }`.
- **`subgroup`** is a heading inside `group`: `"group": "Light", "subgroup": "Fog"`.
- **`collapsed`** on the editor lists headings that start closed, until someone
  opens them: `"collapsed": ["Light/Fog"]`. The browser remembers each toggle.
- An option's **`group`** puts it under that heading in the Editor mode
  dropdown: `{ "value": "a", "label": "A", "group": "Soft" }`.
- **`tabs`** on the editor lists tab names, and the Editor panel draws a tab
  bar. A parameter names its own **`tab`**; without one it takes the tab of its
  subgroup's folder, then its group's folder (see `folders`). Rows with no tab
  go under the first tab. With no tabs declared there is no bar.
- **`folders`** are `{ "group": "Light", "tab"?, "toggle"?, "on"?, "off"?, "disabledWhen"? }`,
  one per group or `group/subgroup` heading. `toggle` is a published parameter id
  and puts an on/off switch in the heading. Off writes `false` for a bool, `0`
  otherwise, or the declared `off`. On restores the value held before it was
  turned off, else `on`, else `true` or `1` (capped at the parameter's `max`).
  Each flip is one undo step. A bool switch parameter loses its own row; a number
  one keeps it. While the folder is off, its other rows are greyed out and not
  editable. `disabledWhen` on a folder greys it the same way and locks its switch.
- **`disabledWhen`** on a parameter takes the same rules as `visibleWhen`, but
  the row stays in view, greyed out and not editable. Hiding stays the default.
  The validator reports a bad rule as `editor/disabled-when`.
- **`row`** on number parameters of one group puts those that share the name on
  one line, with Studio's vector field (X, Y, Z): `"row": "Scale"`. Each field
  writes its own parameter. If any member has an expression, keys or `inherits`,
  or is not a plain number, the members draw as ordinary rows. Keyboard shortcuts
  still apply to a greyed parameter.
- **`inherits`** names the parameter that applies while this one is blank:
  `{ "param": "radius", "blank": -1 }`. Typed props (number, text, bool) refuse
  null when they cook, so declare a `blank` the prop can hold; the node must
  treat it as unset. Editor mode draws a blank row dimmed, with the inherited
  value and "inherits Radius". Scrubbing, typing, picking, keying or a shortcut
  starts from that value and writes an override; Revert writes the blank back.
  A number, bool, vec2 or color without a `blank` has no Revert. A prop driven
  by an expression or keys is never blank in Editor mode. `visibleWhen` reads
  the inherited value there and on the exported page, which shows the row's own
  stored value.
- **A number in a text prop**: a `number`, `slider` or `int` control over a text
  prop edits a number and stores it as text. With `"blank": ""` that gives a
  number row a blank of its own, with no sentinel such as -1.
- **`appliesPresets`** on a `select` makes it the preset picker: picking an option
  that a preset holds for this parameter applies that whole preset, as one undo
  step. The row of preset buttons is then not drawn.

### Scripted buttons and linked controls

```json
"buttons": [
  { "id": "reset-light", "label": "Reset light", "group": "Light",
    "actions": [{ "do": "reset", "group": "Light" }] },
  { "id": "shuffle", "label": "Shuffle", "actions": [{ "do": "randomise", "params": ["hue", "density", "mode"] }] }
],
"links": [
  { "from": "width", "to": "height", "mode": "scale", "by": 0.5 },
  { "from": "size", "to": ["glow"], "mode": "expression", "expression": "clamp(value * 2 + 1, 0, 20)" }
]
```

- **`buttons`** are rows that run `actions` in order when pressed. A button takes
  the same placement keys as a parameter (`group`, `subgroup`, `tab`, `order`,
  `visibleWhen`, `disabledWhen`, `label`, `help`). Each action is
  `{ "do": "set" | "reset" | "randomise" | "step" | "copy" }` with targets in
  `params` and/or `group` (`Light`, or `Light/Fog`). `set` takes `value`,
  `values` (`{ id: value }`) or an `expression`. `reset` writes the value the
  graph was loaded with: in Studio, the value when the document was opened
  (undo and redo keep it; a parameter published later counts from when the
  Editor panel first reads it); in an exported page, the value the page
  loaded with, before any remembered scene. `randomise` picks within `min` and `max`, a select option, or a bool.
  `step` adds `by` (default 1) to a number, or moves a select `by` options and
  wraps. `copy` writes the value of `from`. Numbers are clamped to the target's
  range, and `int` rounds.
- **`links`** make `from` drive `to` (one id or a list). `mirror` (the default)
  copies the value, `offset` adds `by`, `scale` multiplies by `by`, and
  `expression` computes the value. Links chain: A drives B, and B drives C.
- **Expressions** use numbers, published ids, `+ - * / %`, parentheses, and
  `min max abs round floor ceil sqrt sin cos pow clamp lerp`. In a link,
  `value` is the source's new value. Nothing else can be read: there is no
  `eval`, no globals, no page and no network.
- **Scope.** A button, link or expression may read and write the published
  parameters of its own editor and nothing else. A target that is not one,
  an unknown action, a malformed expression, two links that drive one
  parameter, or a cycle of links (`a` drives `b`, and `b` drives `a`) is a
  declaration error (`editor/button-target`, `editor/button-action`,
  `editor/expression`, `editor/link-param`, `editor/link-target`,
  `editor/link-cycle`, `editor/link-mode`).
- **Where they run.** Studio's Editor panel (and so `--studio` exports) and
  the plain exported page both draw the buttons and apply the links. In
  Studio a press, with everything its links write, is one undo step, and a
  linked edit shares its source's step. Links apply when a value is set by a
  row, a press, a preset or a shortcut; a scene or preset that sets the
  target itself keeps its own value.
- **Build panel.** A button is placed like any row: drag it onto a heading,
  tab or slot, or give it a rule. Its `actions` and the `links` are edited in
  the JSON.

### Arrange the panel by dragging (Build panel)

The keys above can be set by hand in Studio. In Editor mode, the Editor panel's
**Build panel** button (off by default) puts a drag handle (⠿) on every row and
heading. The panel stays live while you arrange it, so it is its own preview.
Building also shows rows that `visibleWhen` hides right now ("hidden now") and
the bool switch rows a heading stands for, so you can arrange them too.

- **Drop a row before another row** to put it there, in that row's group and subgroup.
- **Drop a row on a heading** to move it to the end of that group or subgroup.
  Use the slot under the rows to take it out of its group.
- **Drop a heading on another heading** to reorder the groups (`editor.groups`),
  or the subgroups of one group. A subgroup dropped on another group moves there.
- **Drop a row or a heading on a tab** to put it under that tab: a row gets
  `tab`, and a heading gets its folder's `tab`, with its rows' own `tab` cleared
  so they follow it. Build mode always shows the tab bar, with a field to add a tab.
- **Drop a number on another row's X/Y/Z slot** to put both on one line. They
  share a `row` name: the target's, else the shared start of their labels
  (`Scale X` and `Scale Y` give `Scale`).
- **Drop a parameter on a heading's switch slot** to make it the folder's `toggle`.

Each row's and heading's ⋯ menu does the same from the keyboard: Move up and
Move down (or ↑ and ↓ on a focused handle), the group (or a new `Group/Sub`), the
tab, the X/Y/Z row and the switch. It also sets a row's `visibleWhen` and
`disabledWhen` as one condition: a parameter, a test (`equals`, `ne`, `gt`,
`gte`, `lt`, `lte`) and a value read as JSON, else as text. A combined rule
(a list, `any`, `in`) can only be cleared there; edit it in the JSON.

Every drop or menu change is one undo step and marks the graph unsaved, like
any other edit in Studio. It writes only the keys above, so the file says what
`cascade export` ships, and every other key, known or not, is kept. A move
renumbers `order` within the group it lands in. A row that leaves its group
loses its `row`. A drop that would change nothing writes nothing. A graph with
no `editor` section has no Build panel button; publish a parameter first. A
`--studio` export has no button either, because it cannot save.

### Optional keys read by Editor mode in Studio

```json
"viewport": { "camera": { "position": [0, 1, 5], "target": [0, 0, 0], "fov": 40 }, "background": "#101010", "fit": "contain" },
"objects": [{ "id": "body", "label": "Body", "node": "volume", "parameters": ["size", "softness"] }],
"shortcuts": [
  { "key": "Mod+ArrowUp", "param": "size", "step": 1 },
  { "key": "T", "param": "outline", "toggle": true },
  { "key": "1", "preset": "calm" }
],
"theme": { "accent": "#ff5000", "background": "#0b0b0b", "text": "#eee", "muted": "#888", "border": "#333", "font": "DM Mono, monospace" },
"storage": { "adapter": "local" },
"help": "Drag a slider, or press 1 for the calm preset."
```

- **`viewport`** holds defaults a viewer may start from: a camera
  (`position` and `target` as `[x, y, z]`, `fov` in degrees), a CSS
  `background` and `fit` (`contain`, `cover` or `actual`). The keys are
  declared and validated here. The viewer decides whether to read them, and a
  camera someone has already moved stays where it is.
- **`crops`** are named views in the Viewer's Crops list, shipped with exports:
  `[{ "name": "Cover", "node": "blocks", "camera": { "yaw": 30, "pitch": 10 }, "gate": "4:5" }]`.
  `camera` holds camera props by name; `node` and `gate` are optional.
- **`objects`** are named things someone can pick. The Editor panel lists them
  as chips. Picking one narrows the parameters to its `parameters` (all of
  them if it names none) and sets the `editorSelection` store, so a viewer can
  frame its `node`. Picking it again clears the pick, and leaving Editor mode
  clears it too.
- **`shortcuts`** bind a key to a preset (`preset`) or to one change of a
  published parameter (`param` with exactly one of `set`, `step` or
  `toggle`). A `step` is clamped to the parameter's `min` and `max`. Keys are
  `+`-joined, such as `Mod+Shift+R` or `ArrowUp`. `Mod` is ⌘ on a Mac and
  Ctrl elsewhere, and `Cmd` and `Ctrl` mean `Mod` too. Shortcuts fire only
  while the Editor panel is open and focus is not in a text field. Each one is
  a single undo step.
- **`theme`** restyles the Editor panel only. Studio's other panels and the
  viewer keep their own look. The values must be plain CSS colours and a font
  family list. Anything else is refused, because the values become CSS in the
  page.
- **`storage`** adds a Versions list to the panel with Save version, Open,
  Label and Fork. Versions form a tree. Each one records its `parent` and its
  `line`, and a fork starts a new line from an existing version. `local`
  (the browser's localStorage, keyed by `namespace`, which defaults to the
  editor id) is built in. A host can add another backend, such as a database
  or a share service, by implementing `EditorStorageAdapter`
  (`list`, `load`, `save`, `fork`, `label`, in `packages/contracts`) and
  calling `registerEditorStorage(name, factory)` from `src/editor/editorStorage.ts`.
  `storage.adapter` then names it. `options` reach the adapter unchanged.
  They ship with the export, so they must never hold secrets. An adapter name
  that nobody registered shows no Versions list.
- Lists of objects in JSON props, the per-item pane and saved-version order: see [EDITOR_LISTS.md](EDITOR_LISTS.md).
- **`help`** is plain text shown at the top of the Editor panel.
- **`studio`** (`{ "url": "https://studio.host:port" }`) is the Studio a
  `--studio` export offers to open; see Export as Studio, above.

`validateEditor` checks these keys through `validateEditorKeys` in
`packages/contracts`. The checks catch a shortcut or object that names an
unknown parameter or preset, a key bound twice, an object whose `node` is
missing, and a theme value that is not a plain colour or font name.

## On a phone

The same export works on a phone without any extra setup. The preview fills the
top of the screen. Pinch to zoom, drag to pan, and double-tap to fit. The
controls sit in a bottom sheet with a handle and three snap points (peek, half
and full), and the groups start folded. Every control is at least 44 px with
16 px text, and numbers have − and + steppers. The header shrinks to the title
and a ⋯ menu, which holds the presets, the scene buttons, Inspect stages, the
exports and the last cook time. A pulsing dot shows the graph is cooking. Exports and
saved scenes open the share sheet (Save to Files, Photos, AirDrop) and fall back to a
download. File controls open the file picker. In landscape, the controls move to a side
panel. Desktop is unchanged.

## Scene files

A scene is what someone saved in an editor (`*.scene.json`):

```json
{
  "format": "cascade.scene",
  "version": 1,
  "graph": { "id": "cloud-type", "version": "h77d97e88f213c05d" },
  "name": "Derya, cover v2",
  "values": { "text": "CLOUD\nTYPE", "strength": 0.3, "seed": 11 },
  "files": {
    "font":  { "name": "HelveticaNowDisplay-Md.otf", "size": 81234, "sha256": "…" },
    "image": { "name": "sky.png", "mediaType": "image/png", "size": 50211, "sha256": "…", "data": "<base64>" }
  },
  "savedAt": "2026-10-11T15:00:00Z"
}
```

- **`graph.version`** is a hash of the editor id, the parameter interface and
  the structure of the exported subgraph. Tuning a value in Studio leaves it
  unchanged. Rewiring the graph or renaming a published parameter changes it.
- **A mismatch degrades rather than failing.** Another version or editor id is
  a warning. Unknown parameters are ignored with a warning. A value of the
  wrong kind is skipped with a warning. Missing parameters take the graph's
  values.
- **Files:** a file up to 2 MB is embedded unless its parameter says
  `embed: "never"`. A referenced file is matched by name and hash. In the
  editor, that is a file the person dropped before in the same browser. In
  Studio or the CLI, it is a file of that name under `assets/` (including
  `assets/fonts/licensed/`) or `licensed/`. If no match is found, the graph's
  file is kept and the person is told what to supply.

**Where scenes open:**

- **Exported editor:** "Open scene…" and "Save scene", or drop a
  `.json` file on the viewer.
- **Studio:** File › Open Scene… applies a scene to the open graph as an
  unsaved edit. Embedded files go into the project's `assets/`. File › Save
  Scene… writes one.
- **CLI:**
  - `cascade scene index.cascade s.scene.json --out new.cascade` writes a copy of the graph with the scene applied.
  - `cascade run index.cascade --scene s.scene.json --write preview-svg.svg=out.svg` renders with a scene and writes a chosen output.

The same scene gives byte-identical output in the editor and under `cascade run`.

## Limits

- Only browser-runnable definition-v1 nodes ship. Python, shell and dynamic
  nodes are listed together as "not exportable". Port them to TypeScript, or
  freeze their output. A node that draws ships when it uses `cascade/image`
  (PROJECT_AUTHORING.md, "Draw an image in any host"); fonts and images it
  reads must be shipped files (`editor.assets`, `editor.fonts`, frozen files).
- The editor cooks in a module worker. Unchanged stages are reused
  (`run({ reuse: true })`), so only the stages after an edit re-cook, and the
  page stays responsive while they do. Values cross to the page by structured
  clone; a value that cannot be cloned is shown as a description.
- In Studio, a parameter's `share` toggle in the Inspector publishes it, with
  label, group and range fields, and Build panel arranges the rows (above).
  Presets, outputs and help text are still edited with `cascade publish` or in
  the JSON.
