import fs from 'node:fs';
import path from 'node:path';

/**
 * The range a scaffolded project asks for, derived from the CLI's own version
 * rather than written down.
 *
 * It was hardcoded, and it went stale exactly the way the *name* half of this
 * dependency once did: the CLI moved to 0.3.0 while the template still said
 * `^0.2.0`, so every project the new CLI scaffolded would have installed the
 * previous release and then failed in ways nobody would trace back to here.
 * A caret range on the CLI's own minor cannot drift, because there is nothing
 * left to forget to update.
 *
 * The fallback exists because a `package.json` that cannot be read is not a
 * reason to scaffold nothing — but `*` is deliberately loud rather than a
 * plausible-looking pin that might be wrong.
 */
function cascadeVersionRange(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
    ) as { version?: string };
    const match = /^(\d+)\.(\d+)\./.exec(pkg.version ?? '');
    return match ? `^${match[1]}.${match[2]}.0` : '*';
  } catch {
    return '*';
  }
}

const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NODE_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/;

export function createProject(projectsRoot: string, name: string): string {
  if (!PROJECT_NAME.test(name)) {
    throw new Error('Project names use lowercase letters, numbers, and hyphens (maximum 64 characters).');
  }

  const root = path.resolve(projectsRoot);
  const directory = path.resolve(root, name);
  if (path.dirname(directory) !== root) throw new Error('Project path escapes the configured projects directory.');
  if (fs.existsSync(directory)) throw new Error(`Already exists: ${directory}`);

  fs.mkdirSync(path.join(directory, 'nodes'), { recursive: true });
  fs.mkdirSync(path.join(directory, 'assets'));
  writeJson(path.join(directory, 'cascade.json'), { name });
  writeJson(path.join(directory, 'index.cascade'), {
    name,
    version: '0.2',
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    connections: [],
    annotations: [],
  });
  writeJson(path.join(directory, 'package.json'), {
    name,
    private: true,
    type: 'module',
    scripts: {
      check: 'tsc --noEmit',
      validate: 'cascade validate index.cascade',
      'check:graph': 'cascade check index.cascade',
      inspect: 'cascade inspect index.cascade',
      run: 'cascade run index.cascade',
    },
    // Aliased, not renamed: the package publishes as `@field/cascade` because
    // the bare name belongs to somebody else on npm — and a scaffolded project
    // asking for `cascade` would silently install that stranger's package.
    // The alias keeps every `cascade/contracts` import in a project working.
    devDependencies: {
      cascade: `npm:@field/cascade@${cascadeVersionRange()}`,
      typescript: '^6.0.0',
    },
  });
  writeJson(path.join(directory, 'tsconfig.json'), {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      noEmit: true,
    },
    include: ['nodes/**/*.ts'],
  });
  fs.writeFileSync(path.join(directory, '.gitignore'), '.cascade-cache/\n.cascade/cache/\n.cascade/runs/\nrenders/\nnode_modules/\n');
  // Everything an agent needed to discover the hard way. Marcus watched a
  // console-launched Claude spend twenty tool calls working out the document
  // format, the connection shape, and whether an oscillator node existed —
  // then asked for better instructions. This is them. The costly facts are the
  // silent ones: a document with `type` instead of `module`, or missing
  // `source`, loads and executes and does nothing.
  fs.writeFileSync(path.join(directory, 'AGENTS.md'), `# Cascade project

Read \`node_modules/cascade/AGENTS.md\` for the framework itself. What follows is what an agent working in *this* project needs.

## Use what exists first

1. Is there a node for this? Use it.
2. Can existing nodes be combined to do it?
3. Can a setting or an expression on an existing node do it?
4. Would one new option on an existing node do it?
5. Write one small new node, taking and giving the shared data types (\`geometry\`, \`image\`, \`scene\`, \`camera\`).
6. Very specific drawing code: one packed node, its description marked "to break up". \`npx --no-install cascade piece piece.ts\` writes one; it is the last resort.

**Before building, list in a few lines what you will reuse and what is missing.**

**Search by what you want, in plain words:** \`npx --no-install cascade help node --search "scatter dots over a shape"\` (MCP \`node_help\` with \`search\`). It ranks nodes by how well they match, over the built-in nodes, this project's own and Cascade Commons, the shared library (3D print files, upscaling, contact sheets, video, plotting and more). Commons nodes this project has not added are listed as NOT ADDED, with the command and the \`cascade.json\` key that add them: add one rather than writing your own version. \`node_modules/cascade/doc/NODE_REFERENCE.md\` has every built-in node's inputs, props and outputs.

**A new node says why:** \`npx --no-install cascade node <Name> --why "<why existing nodes do not do>"\` writes \`why: '<one line>'\` into its definition; a piece file takes \`export const why = '...'\`.

### Recipes from existing nodes

Built-in nodes only, each cooked and looked at (names without \`cascade.\`). The first three use a \`core.Camera\` with \`projection: orthographic\` into Render, whose \`size\` matches the camera's \`resolution\`.

- **Dots over a shape:** \`geo.Circle\` (the shape) → \`geo.Scatter\` → \`geo.Attribute\` → \`geo.CopyToPoints\` target; \`geo.Circle\` (the dot) → \`geo.PolyExtrude\` → its source; then \`geo.Attribute\` → \`scene.Scene\` → \`geo.Render\`. Both circles \`type: poly\`. First Attribute sizes the dots: \`pscale\`, \`setBy: expression\`, \`0.03 + 0.1 * (1 - hypot(@P.x, @P.y) / 4)\`. PolyExtrude \`distance: 0.05\`, because Render fills solids and only outlines flat shapes. Second Attribute colours them after the copy: \`Cd\`, \`attributeClass: primitive\`, \`attributeType: vector4\`.
- **Displaced lines:** \`geo.Grid\` → \`geo.Delete\` → \`geo.CopyToPoints\` target; \`geo.Rectangle\` → its source; then \`geo.Resample\` → \`geo.Mountain\` → \`scene.Scene\` → \`geo.Render\`. Rectangle \`size: [10, 0]\` is the line. Grid \`plane: xy\`, \`rows: 60\`, \`columns: 2\`; Delete points \`0-119:2\` with \`keepPoints\` leaves one point per line. Resample \`length: 0.04\`; Mountain \`along: direction\`, \`elementSize: [2.5, 1.6, 1]\`.
- **Particle flow:** \`core.Time\` → \`pop.Simulate\` frame; \`geo.Circle\` → its geometry; Simulate \`trails\` → \`scene.Scene\` → \`geo.Render\`. \`birth_area: [-100, -100, 100, 100]\`, \`noise_amplitude: 40\`, \`noise_frequency: 0.012\`, \`airresist: 1.2\`, \`trail_length: 90\`, \`birth_hue\` for colour; pin Time's \`frame\` (120) for a still. Camera \`orthowidth: 200\`.
- **Lit 3D form:** \`geo.Sphere\` → \`geo.Mountain\` → \`geo.Normal\` → \`geo.Material\` → \`scene.Scene\` → \`geo.Render\`, with two \`scene.Light\` (\`distant\`, and \`ambient\` at 0.18) into the same Scene. Sphere 96 × 192; Material \`setColor: true\`, \`roughness: 0.35\`; wire Material into the camera's \`frame\` to fit the picture; Render \`groundShadow: 0.35\`.
- **Finished poster:** \`image.Ramp\` + \`image.Text\` → \`image.Composite\` (\`normal\`) + \`image.Noise\` → \`image.Composite\` (\`soft-light\`, \`opacity: 0.35\`). Noise \`scale: 0.9\`, \`iterations: 2\` reads as grain. Set the same \`resolution\` on Ramp, Text and Noise. Any Render above can replace the Ramp.

## Common commands

- Run \`npm install\` in this directory first. Scripts use the project's installed Cascade version; use \`npx --no-install cascade\` for direct local CLI commands.
- \`npm run check\` — type-check custom nodes.
- \`npm run check:graph\` — statically check the graph and node definitions.
- \`npm run validate\` — validate \`index.cascade\`.
- \`npm run run\` — execute headlessly without Studio.
- \`cascade .\` — launch local Studio on loopback.
- \`cascade . --host KURO --port 3030\` — launch for \`http://KURO:3030\` on a trusted VPN/LAN.

Do not start another Cascade process on an occupied port. Remote access requires
both the explicit bind address and the exact trusted browser hostname.

## Choosing a variant

\`npx --no-install cascade ladder index.cascade <node> --name <name> --seeds 1,2,3\` cooks the variants side by side; \`cascade pick <ladder id> <n>\` locks the approved one. To let Marcus pick on his phone in the Cairn web chat, add \`--cairn <Substrate vault>/<space>/_attachments/ladders/<ladder id> --json\`, post \`data.cairnChoice\` (a \`cairn:choice\` fence, at most 8 pictures) in the reply as is, and when "Picked: <label> (pick:<id>:<n>)" comes back run \`cascade pick <id> <n>\` and reply with that locked image. See \`node_modules/cascade/doc/CLI_REFERENCE.md\`, "Picking a ladder variant in Cairn".

## The \`.cascade\` document format

Hand-editing is supported. Preserve metadata, source fields, IDs, and valid connection endpoints, then run the static checks. This example uses the node below; save it at \`nodes/Multiply/index.ts\` before running the graph.

\`\`\`json
{
  "version": "0.2",
  "metadata": { "name": "My Sketch" },
  "nodes": [
    {
      "id": "multiply",
      "module": "project.Multiply",
      "position": [240, 200],
      "source": "project",
      "props": { "factor": { "value": 2, "expression": "2 + sin($T)" } }
    }
  ],
  "connections": [],
  "annotations": []
}
\`\`\`

Five things that are easy to get wrong:

- **Use \`module\` for the module identity and \`"source": "project"\` for project modules.** Unresolved modules need investigation even when validation only warns.
- **\`position\` is \`[x, y]\`**, an array, not \`{x, y}\`.
- **Definition-v1 stored parameter values belong under \`props\`.** A leftover \`params\` array is not read by the deterministic runtime; \`runtime/stray-params\` warns about stranded values.
- **A connection is a pair of triples**: \`[[fromNode, portIndex, portName], [toNode, portIndex, portName]]\`. Direction comes from *position in the pair* — first is the source. The middle number is the **port index**, not a direction.
- **A prop is a bare value or \`{ value, expression?, channel? }\`.** Channels take precedence over expressions, then stored values. Save the binding, not just its value at the playhead.

## Design the graph, not one big node

A piece is several nodes, each doing one job: load the data, lay it out, colour it, draw it, export it. Do not write one 300-line node that does all of it. The graph is the record Marcus inspects, so each node boundary should be a place worth looking at, with the parameters that matter on it.

Clean graph design is clean code design:

- **One responsibility per node**, named for what it does (\`layout_rings\`, not \`main\`).
- **Data flows through typed ports**, never through module-level state or files one node writes and another reads behind the graph's back.
- **What varies is a parameter**; seeds, counts and colours are on the node, not constants in the code.
- **Shared helpers go in \`lib/\` or the kit**; the node is the unit you compose and reuse.

Split a node when it does two of load, generate, style, render and export, or when its \`execute\` grows past about 150 lines.

## Expressions before a node

**Parameters can hold expressions**, and this is usually the answer to anything time-based. The variables are Houdini's:

| | |
|---|---|
| \`$F\` | frame, integer |
| \`$FF\` | frame, fractional |
| \`$T\` | seconds — **zero on the first frame** |
| \`$FPS\` | rate |
| \`ch("node/param")\`, \`ch("./param")\` | read another parameter |

So "oscillate the angle" is \`sin($T) * 40\` in the \`angle\` prop. **There is no built-in oscillator node and you do not need one.** A node earns its place when it produces geometry or pixels, or when several parameters share a computation.

\`fit\`, \`fit01\`, \`clamp\`, \`lerp\`, \`smooth\`, \`noise\` and \`random\` are all available inside an expression.

The maths library is exposed bare, so write \`sin(x)\` rather than \`Math.sin(x)\`. Angles are in **radians**, unlike Houdini; \`sind\`, \`cosd\`, \`tand\`, \`radians()\` and \`degrees()\` are there for a formula carried across, and \`PI\`, \`TAU\` and \`E\` are in scope.

## Writing a node

Project nodes live at \`nodes/<name>/index.ts\`, one folder per module, referenced as \`project.<name>\`. Write them in the **definition-v1** style, which is what \`cascade node <Name>\` scaffolds:

\`\`\`ts
import type { NodeDefinition, NodeExecutionContext } from 'cascade/contracts';

export const definition = {
  apiVersion: 1,
  label: 'Multiply',
  icon: 'Circle',                    // a Lucide icon name
  runsOn: 'portable',                // 'portable' | 'browser' | 'server'
  inputs: {
    value: { kind: 'data', type: 'float', default: 3 },
  },
  outputs: {
    result: { kind: 'data', type: 'float' },
  },
  props: {
    factor: { type: 'float', default: 2, min: 0, max: 10, step: 0.1 },
  },
} as const satisfies NodeDefinition;

export function execute(context: NodeExecutionContext<typeof definition>) {
  context.outputs.result.set(context.inputs.value * context.props.factor);
}
\`\`\`

The declaration is the point: ports, types, props and the execution locus are read from the literal without running anything, which is what \`cascade check\` inspects and what the Definition panel shows. \`execute\` then does computation only — it never declares a port.

### Use the vector types

Anything with an x and a y is **one** \`vec2\`, not two floats. Same for \`vec3\` and \`vec4\`, with \`vec2i\`, \`vec3i\` and \`vec4i\` for integer counts and pixel sizes. Positions, offsets, scales, and resolutions use vector ports; colours use the core \`color\` type.

\`\`\`ts
// Wrong
props: { offset_x: { type: 'float', default: 0 }, offset_y: { type: 'float', default: 0 } }

// Right
props: { offset: { type: 'vec2', default: [0, 0] } }
\`\`\`

Not a style preference. Two floats that are really one vector cannot be connected to a \`vec2\` output, get two rows in the Inspector instead of one control, need two keyframes to animate one movement, and let a graph carry an x without its y. The type system knows what a \`vec2\` is; it cannot know that \`offset_x\` and \`offset_y\` belong together.

Split only when the components differ in kind. Vector props support \`min\`, \`max\`, and \`step\`, with one range across their components.

Studio and a compatible CLI host cook this style. **Studio** builds ports from the compiled definition and calls \`execute\` with a real \`NodeExecutionContext\`; **\`cascade run\`** uses the deterministic runtime when the node's execution locus and capabilities are supported. A browser-only declaration still prevents a Node-host run.

The **dynamic** style — \`execute(node, graph)\` declaring ports with \`node.in\`, \`node.param\`, and \`node.out\` — remains supported by Studio and the CLI compatibility engine. It cannot provide the same static checks. Studio may mix both styles; the CLI rejects mixed graphs. Convert deliberately with saved-value and output comparisons.

Definition-v1 props support default \`expression\` values. An explicitly saved value overrides that default, even when equal to the numeric default. Both fully definition-v1 and supported dynamic graphs can render sequences with \`cascade run index.cascade --frames 1-100\`, subject to host capabilities. \`cascade render index.cascade --node <id>\` renders the same sequence across worker processes and encodes a half-size preview mp4; it needs each frame written to its own file (the frame in the name, or \`saveImage\` with \`cachePath\`, which is content-addressed), and refuses a node that writes one fixed path.

For a standalone browser page or embed, use \`cascade build index.cascade --out web-player\` with a new output directory. Add \`--asset assets/file.svg\` for each asset addressed from code; typed literal asset/image references in the document are included automatically. Serve the result over HTTP(S). This player supports definition-v1 browser/portable nodes with assets or GPU capabilities, not server operations or dynamic modules. See \`node_modules/cascade/doc/WEB_PLAYER.md\` for iframe and programmatic controls.

Either way the module is a real ES module and the loader needs the \`execute\` export. Top-level side effects do not belong in it.

## Rendering

Prefer Canvas 2D, WebGL, and WebGPU for interactive rendering. Use Python or another server stage for libraries and tools that require it. Transport, serialization, and cold starts can affect parameter-drag latency; persistent workers can avoid repeated process/model startup.

Definition-v1 image nodes can use \`saveImage(canvas, cachePath(context.nodeId, '.png'))\` from \`cascade/io\`. The instance ID provides a cache namespace, not graph access. Final artefacts may instead use an explicit filename. Optional Skia supplies Canvas2D APIs; optional Dawn separately supplies WebGPU. Neither overrides a browser-only declaration or supplies the DOM.

Use \`browser\` only for code that genuinely needs the page, such as the DOM or WebGL. Prefer \`new OffscreenCanvas(width, height)\` to \`document.createElement('canvas')\` when both hosts can run the same node.

WebGPU nodes declare \`capabilities: ['gpu']\` and use \`context.capabilities.gpu\` for the shared device and per-node cache. Portable GPU nodes run in Studio or the optional Dawn CLI host. With \`capabilities: ['gpu', 'assets']\`, \`renderTarget(context, w, h)\` from \`cascade/gpu\` gives a cached rgba8unorm texture and \`await writeTexture(context, texture)\` returns the image ref for an \`image\` output; \`readTexture\` gives raw RGBA8 bytes. \`texture\` ports pass a live GPU texture made with \`outputTexture(context, name, spec)\` to the next node. For agent image feedback use \`cascade run index.cascade --frames 1 --json --timeout 60000\`; see \`node_modules/cascade/doc/HEADLESS_GPU.md\` for limitations.

## Finding out what exists

- \`node_modules/cascade/doc/PROJECT_AUTHORING.md\` — project layout and the node contract.
- \`node_modules/cascade/ARCHITECTURE.md\` — what each package owns.
- \`GET /api/nodes\` on the running server — the project's own modules, with their \`runsOn\` and icons.
- \`node_modules/cascade/dist/runtime/builtins/\` — the built-in node definitions, as the shipped type declarations. (\`packages/\` is not in the published \`files\` list, so an installed copy has no source tree.)
- The **Definition panel** in Studio shows, for any selected node, where it is defined and what it declares.

## Verification and shared development

Cascade's build refreshes \`dist/\`, which running Studio servers may serve. Coordinate a core rebuild with anyone using that checkout; routine sketch edits do not require rebuilding Cascade.

Use \`npm run check:graph\` for static checks and \`npm run run\` for a compatible headless graph. A browser-only node may pass static checks with an environment warning and still be refused by the CLI; verify it in Studio instead. Compare actual outputs after edits and distinguish recorded measurements from tests run in the current session.
`);
  return directory;
}

export function createNode(projectRoot: string, name: string): string {
  if (!NODE_NAME.test(name)) {
    throw new Error('Node names start with an uppercase letter and contain only letters or numbers.');
  }
  const directory = path.resolve(projectRoot, 'nodes', name);
  if (fs.existsSync(directory)) throw new Error(`Already exists: ${directory}`);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'index.ts'), nodeSource(name));
  return directory;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function nodeSource(name: string): string {
  return `import type { NodeDefinition, NodeExecutionContext } from 'cascade/contracts';

export const definition = {
  apiVersion: 1,
  label: '${name}',
  runsOn: 'portable',
  inputs: {
    value: { kind: 'data', type: 'float', default: 0 }
  },
  outputs: {
    result: { kind: 'data', type: 'float' }
  }
} as const satisfies NodeDefinition;

export function execute(context: NodeExecutionContext<typeof definition>) {
  context.outputs.result.set(context.inputs.value);
}
`;
}
