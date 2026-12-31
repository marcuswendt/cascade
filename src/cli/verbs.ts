/**
 * Every `cascade` verb, once.
 *
 * One row per command line (`run`, `graph read`, `node add`, `lock verify`)
 * holds what the CLI needs to know about it: its usage and summary for
 * `--help`, the handler that runs it, how it treats `--json` and `--help`, the
 * command-line options of the graph editing verbs, and the MCP tools that
 * call it. `index.ts` dispatches from this table, `graphCommands.ts` parses
 * from it and `mcp.ts` builds its tool list from it, so a new verb is one row
 * here plus its handler and its line in doc/CLI_REFERENCE.md
 * (`tests/cli-verbs.test.ts` checks the docs). A graph editing verb's operands
 * become its edit operation in graphOperations.ts (by verb name); `--help` is
 * built in helpText.ts.
 *
 * This file is on every command's start-up path (with index.ts and
 * jsonEnvelope.ts: tests/cli-cold-start.test.ts counts three modules): it must
 * not import anything heavier than a type, and a new helper goes in one of the
 * modules above, not in a new file imported from here. Handlers are loaded when
 * their verb runs.
 */

import type { GraphEditOperation } from '../../packages/runtime/src/edit/index.js';

/** Which module runs a verb. Each is loaded only when one of its verbs runs. */
export type Handler =
  | 'studio' // server/src/cliCommands.ts: Studio, `new`, `node <Name>`, `projects`, `serve`
  | 'run' // runCommand.ts: run, validate, check, inspect
  | 'render'
  | 'renderWorker'
  | 'build'
  | 'editor' // editorCommands.ts: export, publish, freeze, scene
  | 'parity'
  | 'graph' // graphCommands.ts
  | 'lock' // locks/commands.ts
  | 'mcp'
  | 'view' // viewCommands.ts: params, open
  | 'help' // helpCommand.ts: help node
  | 'doctor' // doctorCommand.ts
  | 'sweep' | 'look' | 'piece'; // sweep.ts, look.ts, piece.ts

/**
 * `--json`:
 * - `envelope`: the flag is removed and the command runs with its console captured into `{ ok, data, warnings }`;
 * - `keep`: the command keeps the flag and prints its own JSON, which becomes `data`;
 * - `studio`: the command opens Studio, which has no JSON output, so `--json` is an error.
 */
export type JsonMode = 'envelope' | 'keep' | 'studio';

export type OptionKind = 'value' | 'list' | 'flag';

/** Parsed graph-command arguments (see `parseArguments` in graphCommands.ts). */
export interface ParsedArguments {
  readonly positional: string[];
  readonly values: Record<string, string | undefined>;
  readonly lists: Record<string, string[] | undefined>;
  readonly flags: Set<string>;
}

/** What an MCP tool does when called. Every kind ends in the CLI's own code path. */
export type McpCall =
  /** Apply edit operations in the server process, as `cascade edit` does. */
  | { readonly kind: 'edit'; readonly operations: (args: Record<string, any>) => GraphEditOperation[] }
  /** Run a graph command in the server process; `argv` is its command line, paths already resolved. */
  | { readonly kind: 'graph'; readonly argv: (args: Record<string, any>, resolve: (file: string) => string) => string[] }
  /** Run `cascade <argv> --json` as a child process. */
  | { readonly kind: 'cli'; readonly argv: (args: Record<string, any>, resolve: (file: string) => string) => string[]; readonly timeoutMs?: (args: Record<string, any>) => number | undefined };

export interface McpToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly call: McpCall;
}

export interface Verb {
  /** The words that select it: `run`, `graph read`, `lock verify`. */
  readonly name: string;
  readonly aliases?: readonly string[];
  /** What follows the name in `--help`. */
  readonly usage: string;
  readonly summary: string;
  readonly section: 'studio' | 'run' | 'share' | 'agents' | 'graph' | 'locks' | 'internal';
  readonly handler: Handler;
  readonly json: JsonMode;
  /** `--help`: `own` passes it to the handler, `main` prints the CLI's help. */
  readonly help: 'own' | 'main';
  /** `--version`: `main` prints the CLI's version, `handler` passes it on. */
  readonly version: 'main' | 'handler';
  /** Command-line options, without `--` (graph editing verbs; the others parse their own). */
  readonly options?: Readonly<Record<string, OptionKind>>;
  readonly mcp?: readonly McpToolSpec[];
}

// ---------------------------------------------------------------------------
// MCP schema helpers

const graph = { type: 'string', description: 'Path to the .cascade file, relative to the project directory' };
const dryRun = { type: 'boolean', description: 'Validate without writing' };
const outNodes = { type: 'array', items: { type: 'string' }, description: 'Mid-graph node ids whose image outputs are saved as well (--out-node)' };
const env = { type: 'object', additionalProperties: { type: 'string' }, description: 'Environment variables for this run, its Python stages and workers (--env NAME=value)' };
const envArgs = (args: Record<string, any>) => Object.entries((args.env ?? {}) as Record<string, unknown>).flatMap(([name, value]) => ['--env', `${name}=${String(value)}`]);
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

const edit = (operation: (args: Record<string, any>) => GraphEditOperation): McpCall => ({ kind: 'edit', operations: (args) => [operation(args)] });

const xy = object({ x: { type: 'number' }, y: { type: 'number' } }, ['x', 'y']);
const names = { type: 'array', items: { type: 'string' } };
const color = { type: ['string', 'null'], description: 'Hex, such as #7a5cff; null for the default. On an annotation: the ink of a text, the paper of a sticky, the border, fill and title of a frame' };
const annotationUsage = '[--color <hex|none>] [--font-size <px>] [--size <w>[x<h>]] [--at x,y] [--around <node>[,<node>]]...';
const annotationOptions = { color: 'value', 'font-size': 'value', size: 'value', at: 'value', around: 'list' } as const;
const annotationSchema = { text: { type: 'string', description: 'Markdown; the title of a frame' }, color, fontSize: { type: 'number', description: 'Pixels; not for frames' }, size: object({ width: { type: 'number' }, height: { type: 'number' } }, ['width']), position: xy, around: { ...names, description: 'Frame only: ids of the nodes it holds, all on one canvas' } };
const annotationArgs = (args: Record<string, any>) => Object.fromEntries(Object.keys(annotationSchema).filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));

/** What `run`, `validate`, `check` and `inspect` accept (runFlags.ts refuses the rest). `--scene` and `--write` go to the editor handler first. */
const cookFlags = { node: 'list', 'entry-node': 'value', env: 'list', seed: 'value', strict: 'flag', verbose: 'flag', json: 'flag', fresh: 'flag', 'no-cache': 'flag' } as const;
const runOptions = { ...cookFlags, 'out-node': 'list', frames: 'value', fps: 'value', out: 'value', mp4: 'value', crf: 'value', timeout: 'value', 'gpu-runs': 'flag', live: 'flag', scene: 'value', write: 'flag' } as const;

// ---------------------------------------------------------------------------
// The table

const studio = { handler: 'studio', help: 'main', version: 'main', section: 'studio' } as const;
const graphVerb = { handler: 'graph', json: 'envelope', help: 'main', version: 'handler', section: 'graph' } as const;
const lockVerb = { handler: 'lock', json: 'keep', help: 'own', version: 'handler', section: 'locks' } as const;
const runVerb = { handler: 'run', help: 'main', version: 'main', section: 'run' } as const;
const editorVerb = { handler: 'editor', json: 'envelope', help: 'main', version: 'handler', section: 'share' } as const;

export const VERBS: readonly Verb[] = [
  // Projects and Studio
  { ...studio, name: 'new', usage: '<name>', summary: 'Create a Cascade project', json: 'studio' },
  { ...studio, name: 'node', usage: '<Name> [project-directory] [--why "<line>"]', summary: 'Create a deterministic custom node', json: 'envelope' },
  { ...studio, name: 'projects', usage: '[directory]', summary: 'Show or set the default projects directory', json: 'envelope' },
  { ...studio, name: 'serve', usage: 'start|stop|restart|status|logs|install [project] [options]', summary: 'Run Studio as a managed background service (cascade serve help)', json: 'keep', help: 'own', version: 'handler' },

  // Running
  {
    ...runVerb, name: 'run', usage: '<graph-file> [options]', summary: 'Execute a graph file', json: 'keep', options: runOptions,
    mcp: [
      {
        name: 'cook',
        description: 'Run a graph headlessly, optionally only the given node (cascade run). `data.images` lists each image output\'s file; `out` copies them there as <node>[.<port>].<ext>, `outNodes` adds mid-graph nodes. `data.outputs` is { node: { port: value } } as plain JSON (buffers are { $bytes }, huge values { $truncated }).',
        inputSchema: object({ graph, node: { type: 'string' }, out: { type: 'string', description: 'Directory to save image outputs to, project-relative' }, outNodes, env, noCache: { type: 'boolean', description: 'Cook every node, Cache nodes included; do not read or write the per-node result cache (<graph>.cache). The .cascade-cache stage store stays on: intermediates and paid results are still written there. A node own cache (upres engine master) is not reached: set that node cacheMode=rebuild' }, gpuRuns: { type: 'boolean', description: 'Opt in: cook chains of Levels, Invert, Curves, Blur and Composite as one GPU run (within 2 of libvips per byte); libvips is the default' }, timeoutMs: { type: 'number' } }, ['graph']),
        call: {
          kind: 'cli',
          argv: (args, resolve) => [
            'run', resolve(args.graph),
            ...(args.node ? ['--node', args.node] : []),
            ...(args.out ? ['--out', resolve(args.out)] : []),
            ...(args.outNodes ?? []).flatMap((node: string) => ['--out-node', node]),
            ...(args.noCache ? ['--no-cache'] : []),
            ...(args.gpuRuns ? ['--gpu-runs'] : []),
            ...envArgs(args),
          ],
          timeoutMs: (args) => args.timeoutMs,
        },
      },
      {
        name: 'render',
        description: 'Render frames to image files and return the manifest (cascade run --frames). `frames` is 1-100, 1-100x2 or 42.',
        inputSchema: object({
          graph,
          frames: { type: 'string' },
          fps: { type: 'number' },
          out: { type: 'string', description: 'Output directory, project-relative (default renders)' },
          nodes: { type: 'array', items: { type: 'string' } },
          outNodes,
          env,
          scene: { type: 'string', description: 'A scene file to apply first' },
          noCache: { type: 'boolean', description: 'Cook every node, Cache nodes included; do not read or write the per-node result cache (<graph>.cache). The .cascade-cache stage store stays on: intermediates and paid results are still written there. A node own cache (upres engine master) is not reached: set that node cacheMode=rebuild' },
          gpuRuns: { type: 'boolean', description: 'Opt in: cook chains of Levels, Invert, Curves, Blur and Composite as one GPU run (within 2 of libvips per byte); libvips is the default' },
          timeoutMs: { type: 'number' },
        }, ['graph', 'frames']),
        call: {
          kind: 'cli',
          argv: (args, resolve) => [
            'run', resolve(args.graph), '--frames', String(args.frames),
            ...(args.fps ? ['--fps', String(args.fps)] : []),
            ...(args.out ? ['--out', resolve(args.out)] : []),
            ...(args.scene ? ['--scene', resolve(args.scene)] : []),
            ...(args.nodes ?? []).flatMap((node: string) => ['--node', node]),
            ...(args.outNodes ?? []).flatMap((node: string) => ['--out-node', node]),
            ...(args.noCache ? ['--no-cache'] : []),
            ...(args.gpuRuns ? ['--gpu-runs'] : []),
            ...envArgs(args),
          ],
          timeoutMs: (args) => args.timeoutMs ?? 30 * 60_000,
        },
      },
    ],
  },
  { name: 'render', usage: '<graph-file> [--frames <range>] [--node <id>] [--workers N] [--final] [--prores]', summary: 'Render an animation across worker processes, then a preview video (cascade render --help)', section: 'run', handler: 'render', json: 'keep', help: 'own', version: 'handler' },
  { ...runVerb, name: 'validate', usage: '<graph-file> [options]', summary: 'Validate a graph file without executing', json: 'envelope', options: cookFlags },
  {
    ...runVerb, name: 'check', usage: '<graph-file> [options]', summary: 'Statically check node definitions, types, and graph structure; score the layout', json: 'keep', options: { ...cookFlags, fix: 'flag' },
    mcp: [{
      name: 'check',
      description: 'Statically check a graph: node definitions, port types and the host capabilities a run needs (cascade check). `data.layout` scores how cleanly it reads (cost 0 is clean), with examples; it never fails the check.',
      inputSchema: object({ graph, strict: { type: 'boolean' }, fix: { type: 'boolean' } }, ['graph']),
      call: { kind: 'cli', argv: (args, resolve) => ['check', resolve(args.graph), ...(args.strict ? ['--strict'] : []), ...(args.fix ? ['--fix'] : [])] },
    }],
  },
  {
    ...runVerb, name: 'inspect', usage: '<graph-file>', summary: 'Print a machine-readable graph and node-definition summary', json: 'envelope', options: cookFlags,
    mcp: [{
      name: 'inspect',
      description: 'Every node with its classification and full definition (cascade inspect).',
      inputSchema: object({ graph }, ['graph']),
      call: { kind: 'cli', argv: (args, resolve) => ['inspect', resolve(args.graph)] },
    }],
  },
  // viewCommands.ts
  {
    name: 'params', usage: '<graph-file> [--json]', summary: 'Published parameters and each node\'s stored props in chain order, without cooking (for a viewer)',
    section: 'run', handler: 'view', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'params',
      description: 'A graph\'s parameters as data (cascade params): the editor-published parameters with current values, then every top-level node in chain order (source to output) with its stored props. Does not cook. Cairn draws this beside a render.',
      inputSchema: object({ graph }, ['graph']),
      call: { kind: 'cli', argv: (args, resolve) => ['params', resolve(args.graph)] },
    }],
  },
  {
    name: 'open', usage: '<graph-file> [--node <id>] [--frame <n>] [--lock <id>] [--no-open] [--json]', summary: 'Start Studio for the graph\'s folder if needed and open it on that graph',
    section: 'studio', handler: 'view', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'open',
      description: 'Open a graph in Studio (cascade open): starts the project\'s managed Studio if it is not running and returns `url`, which opens that graph in the full editor. The browser is not launched from here.',
      inputSchema: object({
        graph,
        node: { type: 'string', description: 'Node id (or subnet path such as /sub/blur1) to select, centre on and show in the viewer' },
        frame: { type: 'number', description: 'Timeline frame to seek to' },
        lock: { type: 'string', description: 'Lock id made from this graph: opens on its node (node overrides) and carries lock= in the URL' },
      }, ['graph']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'open', resolve(args.graph),
          ...(args.node ? ['--node', String(args.node)] : []),
          ...(args.frame !== undefined ? ['--frame', String(args.frame)] : []),
          ...(args.lock ? ['--lock', String(args.lock)] : []),
          '--no-open',
        ],
      },
    }],
  },
  { name: 'parity', usage: '<graph-file> [--node <id>] [--seed N] [--tolerance N] [--no-studio]', summary: 'Cook headless twice and through Studio\'s path; report per-node differences', section: 'run', handler: 'parity', json: 'keep', help: 'main', version: 'handler' },

  // Sharing
  { name: 'build', usage: '<graph-file> --out <new-directory> [--asset <file>]...', summary: 'Export a standalone browser player for static hosting or embedding', section: 'share', handler: 'build', json: 'envelope', help: 'main', version: 'handler' },
  {
    ...editorVerb, name: 'export', usage: '<graph-file> (--plan | --out <dir>) [--studio [--studio-url <origin>] [--base <path>] [--mode gallery|editor|studio]] [--deploy vercel]', summary: 'Export the graph\'s published editor as a static site (doc/EDITOR_EXPORT.md)',
    mcp: [{
      name: 'export',
      description: 'Export the graph\'s shareable editor (cascade export): `plan` lists what would ship, `out` writes it.',
      inputSchema: object({ graph, plan: { type: 'boolean' }, out: { type: 'string' } }, ['graph']),
      call: { kind: 'cli', argv: (args, resolve) => ['export', resolve(args.graph), ...(args.out ? ['--out', resolve(args.out)] : ['--plan'])] },
    }],
  },
  {
    ...editorVerb, name: 'share', json: 'keep', usage: '<graph-file | site-directory> [--name <slug>] [--scope <team>] [--protected]',
    summary: 'Export and deploy to Vercel as cascade-<slug>; print the link and record it in shares.json',
    mcp: [{
      name: 'share',
      description: 'Share a graph\'s editor, or a static directory with an index.html, as one link (cascade share): export, deploy to the Vercel project cascade-<name> and return `url`, recorded in the project\'s shares.json. Public unless `protected`.',
      inputSchema: object({
        graph: { type: 'string', description: 'The .cascade file or site directory, relative to the project directory' },
        name: { type: 'string', description: 'Slug; the Vercel project is cascade-<name> (default: the editor id or directory name)' },
        scope: { type: 'string', description: 'Vercel team (default field-io)' },
        protected: { type: 'boolean', description: 'Require Vercel Authentication instead of a public link' },
      }, ['graph']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'share', resolve(args.graph),
          ...(args.name ? ['--name', String(args.name)] : []),
          ...(args.scope ? ['--scope', String(args.scope)] : []),
          ...(args.protected ? ['--protected'] : []),
        ],
        timeoutMs: () => 10 * 60_000,
      },
    }],
  },
  { ...editorVerb, name: 'publish', usage: '<graph-file> <node>.<prop> [--label ...]', summary: 'Publish a node prop as an editor parameter' },
  { ...editorVerb, name: 'freeze', usage: '<graph-file> <node> --fields <a,b>', summary: 'Snapshot chosen fields of a live data source for export' },
  { ...editorVerb, name: 'scene', usage: '<graph-file> <scene.json> --out <new-graph-file>', summary: 'Apply a scene file to a copy of the graph' },

  // Agents
  { name: 'mcp', usage: '[project-directory]', summary: 'Serve these commands as MCP tools over stdio (doc/MCP.md)', section: 'agents', handler: 'mcp', json: 'envelope', help: 'main', version: 'handler' },

  // Graph editing
  {
    ...graphVerb, name: 'graph create', usage: '<graph> [--name <title>]', summary: 'Create a new, empty graph file; never overwrites',
    options: { name: 'value' },
    mcp: [{
      name: 'graph_create',
      description: 'Create a new, empty .cascade graph file. Refuses to overwrite.',
      inputSchema: object({ graph, name: { type: 'string' } }, ['graph']),
      call: { kind: 'graph', argv: (args, resolve) => ['graph', 'create', resolve(args.graph), ...(args.name ? ['--name', args.name] : [])] },
    }],
  },
  {
    ...graphVerb, name: 'graph read', usage: '<graph> [--in <subnet>]', summary: 'Nodes with stored parameters, subnets with their ports, and wires',
    options: { in: 'value' },
    mcp: [{
      name: 'graph_read',
      description: 'Read a graph: nodes with their stored parameters, subnets with their ports, and wires as "a.out -> b.in". Pass `in` to read one subnet.',
      inputSchema: object({ graph, in: { type: 'string', description: 'A subnet id' } }, ['graph']),
      call: { kind: 'graph', argv: (args, resolve) => ['graph', 'read', resolve(args.graph), ...(args.in ? ['--in', args.in] : [])] },
    }],
  },
  { ...graphVerb, name: 'graph layout', usage: '<graph> [--in <subnet>] [--pin <id>[,<id>]]...', summary: 'Re-lay the graph so it reads cleanly, top-down; positions only', options: { in: 'value', pin: 'list' },
    mcp: [{ name: 'graph_layout', description: 'Re-lay a graph so a person can read it: top-down, fewest crossed wires, nothing behind a node, aligned rows and columns. Every subnet level, or `in` one subnet and those inside it. Positions and frame sizes only, and a level moves only when it then scores better. Returns the ids moved and the layout score before and after. Run it after creating a graph or changing one substantially.', inputSchema: object({ graph, in: { type: 'string', description: 'A subnet id' }, pinned: { ...names, description: 'Nodes and annotations that must not move' }, dryRun }, ['graph']), call: edit((args) => ({ op: 'layout', ...(args.in ? { in: args.in } : {}), ...(args.pinned ? { pinned: args.pinned } : {}) })) }] },
  { ...graphVerb, name: 'graph list', usage: '[directory]', summary: 'Every .cascade under a directory, with node and wire counts',
    mcp: [{ name: 'graph_list', description: 'List the .cascade graphs in the project (or a subdirectory), with node and wire counts.', inputSchema: object({ directory: { type: 'string' } }), call: { kind: 'graph', argv: (args, resolve) => ['graph', 'list', resolve(args.directory ?? '.')] } }] },
  {
    ...graphVerb, name: 'node add', usage: '<graph> <type> [--name <id>] [--in <subnet>] [--set k=v]... [--at x,y] [--comment <text>]', summary: 'Add a node by module id or short name',
    options: { name: 'value', in: 'value', set: 'list', at: 'value', comment: 'value' },
    mcp: [{
      name: 'node_add',
      description: 'Add a node. `type` is a module id (cascade.geo.Circle, project.InkVocabulary) or a short name (Circle, InkVocabulary). The node gets a stable kebab-case id unless `id` is given, and is placed next to what it is later wired to.',
      inputSchema: object({
        graph,
        type: { type: 'string' },
        id: { type: 'string' },
        in: { type: 'string', description: 'Subnet to create the node in' },
        set: { type: 'object', description: 'Parameter values by name, as JSON values' },
        position: object({ x: { type: 'number' }, y: { type: 'number' } }, ['x', 'y']),
        comment: { type: 'string' },
        dryRun,
      }, ['graph', 'type']),
      call: edit((args) => ({
        op: 'node.add', module: args.type,
        ...(args.id ? { id: args.id } : {}), ...(args.in ? { in: args.in } : {}),
        ...(args.set ? { set: args.set } : {}), ...(args.position ? { position: args.position } : {}),
        ...(args.comment ? { comment: args.comment } : {}),
      })),
    }],
  },
  {
    ...graphVerb, name: 'node rm', aliases: ['node remove'], usage: '<graph> <node> [--recursive]', summary: 'Remove a node and its wires',
    options: { recursive: 'flag' },
    mcp: [{
      name: 'node_remove',
      description: 'Remove a node and the wires touching it. A subnet with children needs `recursive`.',
      inputSchema: object({ graph, id: { type: 'string' }, recursive: { type: 'boolean' }, dryRun }, ['graph', 'id']),
      call: edit((args) => ({ op: 'node.remove', id: args.id, recursive: args.recursive === true })),
    }],
  },
  {
    ...graphVerb, name: 'node move', aliases: ['node mv'], usage: '<graph> <node>... [--to <subnet|root>] [--at x,y]', summary: 'Move nodes into a subnet, out to the top level, or across the canvas; params and wires stay',
    options: { to: 'value', at: 'value' },
    mcp: [{
      name: 'node_move',
      description: 'Move existing nodes without removing them: `to` a subnet id or "root" (rewires through subnet boundaries), and/or to a canvas `position` (the first node lands there, the rest keep their offsets). Parameters, comments and wires are kept. Nodes must share a subnet.',
      inputSchema: object({
        graph, nodes: { type: 'array', items: { type: 'string' } }, to: { type: 'string', description: 'Subnet id, or "root" for the top level' },
        position: object({ x: { type: 'number' }, y: { type: 'number' } }, ['x', 'y']), dryRun,
      }, ['graph', 'nodes']),
      call: edit((args) => ({
        op: 'node.move', nodes: args.nodes,
        ...(args.to ? { to: args.to } : {}), ...(args.position ? { position: args.position } : {}),
      })),
    }],
  },
  { ...graphVerb, name: 'node color', usage: '<graph> <node>... --color <hex|none>', summary: 'Tint nodes in Studio, or take the tint off', options: { color: 'value' },
    mcp: [{ name: 'node_color', description: 'Tint nodes in Studio; a null `color` takes the tint off. It does not change a cook.', inputSchema: object({ graph, nodes: names, color, dryRun }, ['graph', 'nodes', 'color']), call: edit((args) => ({ op: 'node.color', nodes: args.nodes, color: args.color })) }] },
  { ...graphVerb, name: 'node caption', usage: '<graph> <node>... --side <below|right>', summary: 'Draw node comments under the node, or right of its output dots, clear of the wires', options: { side: 'value' },
    mcp: [{ name: 'node_caption', description: 'Where Studio draws the comments of nodes: `below` (the default; a wire from the output runs through it) or `right` of the output dots. It does not change a cook.', inputSchema: object({ graph, nodes: names, side: { type: 'string', enum: ['below', 'right'] }, dryRun }, ['graph', 'nodes', 'side']), call: edit((args) => ({ op: 'node.caption', nodes: args.nodes, side: args.side })) }] },
  { ...graphVerb, name: 'annotation add', usage: `<graph> <text|sticky|frame> [text] ${annotationUsage} [--name <id>] [--in <subnet>]`, summary: 'Draw text, a sticky note, or a frame behind nodes', options: { ...annotationOptions, name: 'value', in: 'value' },
    mcp: [{ name: 'annotation_add', description: 'Draw text, a sticky note, or a frame behind nodes. A frame takes `around` (sized to fit those nodes, and moves them when dragged in Studio) or both `position` and `size`. Without a position, text and stickies go above the graph.', inputSchema: object({ graph, kind: { type: 'string', enum: ['text', 'sticky', 'frame'] }, id: { type: 'string' }, in: { type: 'string', description: 'Subnet to draw it in' }, ...annotationSchema, dryRun }, ['graph', 'kind']), call: edit((args) => ({ op: 'annotation.add', kind: args.kind, ...(args.id ? { id: args.id } : {}), ...(args.in ? { in: args.in } : {}), ...annotationArgs(args) })) }] },
  { ...graphVerb, name: 'annotation set', usage: `<graph> <annotation> [text] ${annotationUsage}`, summary: 'Change the text, colour, size, position or nodes of an annotation', options: annotationOptions,
    mcp: [{ name: 'annotation_set', description: 'Change a text, sticky or frame; only the fields given change. `around` replaces the nodes of a frame and fits it again.', inputSchema: object({ graph, id: { type: 'string' }, ...annotationSchema, dryRun }, ['graph', 'id']), call: edit((args) => ({ op: 'annotation.set', id: args.id, ...annotationArgs(args) })) }] },
  { ...graphVerb, name: 'annotation rm', aliases: ['annotation remove'], usage: '<graph> <annotation>', summary: 'Remove an annotation; the nodes in a frame stay',
    mcp: [{ name: 'annotation_remove', description: 'Remove an annotation of any kind. The nodes in a frame stay.', inputSchema: object({ graph, id: { type: 'string' }, dryRun }, ['graph', 'id']), call: edit((args) => ({ op: 'annotation.remove', id: args.id })) }] },
  {
    ...graphVerb, name: 'connect', usage: '<graph> <node.output> <node.input> [--no-layout]', summary: 'Wire two ports',
    options: { 'no-layout': 'flag' },
    mcp: [{
      name: 'connect',
      description: 'Wire node.output to node.input. A port name may be omitted when the node has only one on that side. An input already fed is rewired. A node wired for the first time is moved next to its neighbour unless `layout` is false.',
      inputSchema: object({ graph, from: { type: 'string' }, to: { type: 'string' }, layout: { type: 'boolean' }, dryRun }, ['graph', 'from', 'to']),
      call: edit((args) => ({ op: 'connect', from: args.from, to: args.to, ...(args.layout === false ? { layout: false } : {}) })),
    }],
  },
  {
    ...graphVerb, name: 'disconnect', usage: '<graph> <node.output> <node.input> | <node.input>', summary: 'Remove a wire',
    mcp: [{
      name: 'disconnect',
      description: 'Remove the wire from `from` to `to`, or with only `to`, whatever feeds that input.',
      inputSchema: object({ graph, from: { type: 'string' }, to: { type: 'string' }, dryRun }, ['graph', 'to']),
      call: edit((args) => (args.from ? { op: 'disconnect', from: args.from, to: args.to } : { op: 'disconnect', to: args.to })),
    }],
  },
  {
    ...graphVerb, name: 'set',
    usage: '<graph> <node.param> [<value>] [--expr <e> | --clear-expr]\n              [--key <frame>=<value>]... [--remove-key <frame>]... [--interp constant|linear|smooth] [--unset]',
    summary: 'Set a parameter value, expression or keyframes',
    options: { expr: 'value', 'clear-expr': 'flag', key: 'list', 'remove-key': 'list', interp: 'value', unset: 'flag' },
    mcp: [{
      name: 'set',
      description: 'Set node.param: a value (JSON, checked against the declared type; a string is read as `cascade set` reads it, so "0.5" sets a float and JSON text on a string param is kept as text), an expression (null removes it), keyframes, or `unset` to return to the default. A value equal to the default is not stored.',
      inputSchema: object({
        graph,
        target: { type: 'string', description: 'node.param' },
        value: {},
        expression: { type: ['string', 'null'] },
        keys: { type: 'array', items: object({ frame: { type: 'number' }, value: { type: 'number' } }, ['frame', 'value']) },
        removeKeys: { type: 'array', items: { type: 'number' } },
        interpolation: { enum: ['constant', 'linear', 'smooth'] },
        unset: { type: 'boolean' },
        dryRun,
      }, ['graph', 'target']),
      call: edit((args) => {
        const { graph: _graph, dryRun: _dryRun, ...change } = args;
        // A string is read as `cascade set` reads its operand: by declared type.
        return { op: 'set', ...change, ...(typeof args.value === 'string' ? { fromText: true } : {}) } as GraphEditOperation;
      }),
    }],
  },
  {
    ...graphVerb, name: 'subnet create', usage: '<graph> <node>... [--name <id>] [--label <text>]', summary: 'Group sibling nodes into a subnet',
    options: { name: 'value', label: 'value' },
    mcp: [{
      name: 'subnet_create',
      description: 'Group sibling nodes into a new subnet; wires crossing its boundary go through new Input/Output nodes named after the port they carry.',
      inputSchema: object({ graph, nodes: { type: 'array', items: { type: 'string' } }, id: { type: 'string' }, label: { type: 'string' }, dryRun }, ['graph', 'nodes']),
      call: edit((args) => ({ op: 'subnet.create', nodes: args.nodes, ...(args.id ? { id: args.id } : {}), ...(args.label ? { label: args.label } : {}) })),
    }],
  },
  {
    ...graphVerb, name: 'subnet move', usage: '<graph> <node>... --to <subnet|root>', summary: 'Move sibling nodes into a subnet or to the top level',
    options: { to: 'value' },
    mcp: [{
      name: 'subnet_move',
      description: 'Move sibling nodes into another subnet, or to "root", rewiring through the subnet boundaries on the way.',
      inputSchema: object({ graph, nodes: { type: 'array', items: { type: 'string' } }, to: { type: 'string' }, dryRun }, ['graph', 'nodes', 'to']),
      call: edit((args) => ({ op: 'subnet.move', nodes: args.nodes, to: args.to })),
    }],
  },
  {
    ...graphVerb, name: 'subnet dissolve', usage: '<graph> <subnet>', summary: 'Lift a subnet\'s nodes back out and remove it',
    mcp: [{
      name: 'subnet_dissolve',
      description: 'Lift a subnet\'s nodes back into its parent and remove the subnet.',
      inputSchema: object({ graph, id: { type: 'string' }, dryRun }, ['graph', 'id']),
      call: edit((args) => ({ op: 'subnet.dissolve', id: args.id })),
    }],
  },
  {
    ...graphVerb, name: 'edit', usage: '<graph> [operations.json | -] [--look <id>[,<id>]]      apply a batch, all or nothing; --look cooks those nodes onto one small JPEG', summary: 'Apply a batch of operations, all or nothing',
    options: { look: 'value' },
    mcp: [{
      name: 'edit',
      description: 'Apply several operations at once, all or nothing. Each is { "op": "node.add" | "node.remove" | "node.move" | "node.color" | "node.caption" | "annotation.add" | "annotation.set" | "annotation.remove" | "connect" | "disconnect" | "set" | "subnet.create" | "subnet.move" | "subnet.dissolve" | "layout", ... } with the fields of the matching tool (node.add takes `module` and `in`).',
      inputSchema: object({ graph, operations: { type: 'array', items: { type: 'object' } }, dryRun }, ['graph', 'operations']),
      call: { kind: 'edit', operations: (args) => args.operations },
    }],
  },

  // Locks
  {
    ...lockVerb, name: 'lock', usage: '<graph-file> <node> --name <name> [--note ...]', summary: 'Record a render (graph, params, seeds, inputs, code) in locks/<id>.json',
    mcp: [{
      name: 'lock',
      description: 'Record a render as a lock (cascade lock): cooks `node`, writes locks/<id>.json with the graph, params, seeds, input hashes, stored code and output fingerprints.',
      inputSchema: object({
        graph,
        node: { type: 'string' },
        name: { type: 'string' },
        note: { type: 'string' },
        scene: { type: 'string' },
        seed: { type: 'integer' },
        supersedes: { type: 'string' },
        preview: { type: 'string' },
        live: { type: 'boolean' },
      }, ['graph', 'node', 'name']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'lock', resolve(args.graph), args.node, '--name', args.name,
          ...(args.note ? ['--note', args.note] : []),
          ...(args.scene ? ['--scene', resolve(args.scene)] : []),
          ...(args.seed !== undefined ? ['--seed', String(args.seed)] : []),
          ...(args.supersedes ? ['--supersedes', args.supersedes] : []),
          ...(args.preview ? ['--preview', resolve(args.preview)] : []),
          ...(args.live ? ['--live'] : []),
        ],
        timeoutMs: () => 60 * 60_000,
      },
    }],
  },
  {
    ...lockVerb, name: 'replay', usage: '<lock-id> [--out <dir>]', summary: 'Re-render a lock from its stored code and compare fingerprints',
    mcp: [{
      name: 'replay',
      description: 'Re-render a lock from its stored code and compare fingerprints (cascade replay). `data.status` is match or mismatch; `live` uses the current code.',
      inputSchema: object({ lock: { type: 'string' }, out: { type: 'string' }, live: { type: 'boolean' } }, ['lock']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'replay', String(args.lock).endsWith('.json') ? resolve(args.lock) : args.lock, '--project', resolve('.'),
          ...(args.out ? ['--out', resolve(args.out)] : []),
          ...(args.live ? ['--live'] : []),
        ],
        timeoutMs: () => 60 * 60_000,
      },
    }],
  },
  {
    ...lockVerb, name: 'return', usage: '<lock-id> --asset <cairn asset id> [--prompt <text>]', summary: "Render a lock and return it to Cairn as the asset's next version",
    mcp: [{
      name: 'return',
      description: 'Render a lock and hand it back to Cairn (cascade return): replays the lock, then runs `cairn assets version <asset> --file <render> --graph <graph> --lock <lock>`. `data.replay` is match or mismatch.',
      inputSchema: object({ lock: { type: 'string' }, asset: { type: 'string', description: 'Cairn asset id' }, prompt: { type: 'string' }, live: { type: 'boolean' } }, ['lock', 'asset']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'return', String(args.lock).endsWith('.json') ? resolve(args.lock) : args.lock, '--asset', String(args.asset), '--project', resolve('.'),
          ...(args.prompt ? ['--prompt', String(args.prompt)] : []),
          ...(args.live ? ['--live'] : []),
        ],
        timeoutMs: () => 60 * 60_000,
      },
    }],
  },
  { ...lockVerb, name: 'lock verify', usage: '[<lock-id>...]', summary: 'Replay locks and report which still match' },
  {
    ...lockVerb, name: 'locks', usage: '', summary: 'List the project\'s locks (cascade lock --help for all options)',
    mcp: [{
      name: 'locks',
      description: "List the project's locks (cascade locks).",
      inputSchema: object({}, []),
      call: { kind: 'cli', argv: (_args, resolve) => ['locks', resolve('.')] },
    }],
  },
  { ...lockVerb, name: 'cache ls', usage: '<graph-file> [<node>]', summary: 'List the caches beside a graph: <graph>.cache/<node>/<key>/' },
  {
    ...lockVerb, name: 'cache clear', usage: '<graph-file> [<node>] [--key <key>] [--tree] [--force]', summary: 'Clear a graph\'s caches (paid entries stay unless --force)',
    mcp: [{
      name: 'cache',
      description: 'List or clear the caches beside a graph (cascade cache ls|clear): <graph>.cache/<node>/<key>/ with a manifest.json (input, engine, settings, size, cost, parent keys). `clear` keeps paid (protected) entries unless `force`; `tree` also clears every entry built from the cleared ones.',
      inputSchema: object({
        action: { type: 'string', enum: ['ls', 'clear'] }, graph: { type: 'string' }, node: { type: 'string' }, key: { type: 'string' },
        tree: { type: 'boolean' }, force: { type: 'boolean' },
      }, ['action', 'graph']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'cache', String(args.action), resolve(String(args.graph)), ...(args.node ? [String(args.node)] : []),
          ...(args.key ? ['--key', String(args.key)] : []), ...(args.tree ? ['--tree'] : []), ...(args.force ? ['--force'] : []),
        ],
      },
    }],
  },
  {
    ...lockVerb, name: 'ladder', usage: '<graph-file> <node> --name <name> --vary <node.prop>=<a,b,c> | --seeds <a,b,c> [--cairn <vault dir>]', summary: 'Cook 3-5 variants, write a labelled contact sheet and ladders/<id>.json; --cairn makes a tap-to-pick card',
    mcp: [{
      name: 'ladder',
      description: 'Cook `node` once per variant (cascade ladder) and return the contact sheet, each variant image and the record ladders/<id>.json. `vary` maps node.prop to a list of values (zipped; one value applies to all); `seeds` varies the graph seed. Three to five variants is the usual. `cairn` is a directory in the Substrate vault (the space\'s _attachments/ladders/<id>): each variant is copied there and `data.cairnChoice` is a cairn:choice fence to post as is (at most 8 variants); a tap comes back as "Picked: <label> (pick:<id>:<n>)", then call `pick` with ladder <id> and variant <n>.',
      inputSchema: object({
        graph,
        node: { type: 'string' },
        name: { type: 'string' },
        vary: { type: 'object', description: 'node.prop to an array of values, one per variant' },
        seeds: { type: 'array', items: { type: 'integer' } },
        columns: { type: 'integer' },
        note: { type: 'string' },
        live: { type: 'boolean' },
        cairn: { type: 'string', description: 'Absolute vault directory for the variant images; returns data.cairnChoice' },
        vault: { type: 'string', description: 'Absolute vault root the cairnChoice image paths are relative to (default: nearest .obsidian or .git above `cairn`)' },
      }, ['graph', 'node', 'name']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'ladder', resolve(args.graph), args.node, '--name', args.name,
          // Outside the project by design (the vault), so passed as given: absolute.
          ...(args.cairn ? ['--cairn', String(args.cairn)] : []),
          ...(args.vault ? ['--vault', String(args.vault)] : []),
          ...Object.entries((args.vary ?? {}) as Record<string, unknown>).flatMap(([key, values]) => [
            '--vary', `${key}=${(Array.isArray(values) ? values : [values]).map((value) => JSON.stringify(value)).join(',')}`,
          ]),
          ...(args.seeds?.length ? ['--seeds', args.seeds.join(',')] : []),
          ...(args.columns ? ['--columns', String(args.columns)] : []),
          ...(args.note ? ['--note', args.note] : []),
          ...(args.live ? ['--live'] : []),
        ],
        timeoutMs: () => 60 * 60_000,
      },
    }],
  },
  {
    name: 'sweep', usage: '<graph-file> <node>.<prop>=<a,b,c> [<node>.<prop>=<a,b>]... [--node <id>] [--out <dir>] [--frame N] [--final] [--max N]',
    summary: 'Cook every combination of prop values without editing the graph; one labelled sheet and a manifest (preview size unless --final)',
    section: 'run', handler: 'sweep', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'sweep',
      description: 'Render the cartesian product of prop values of a graph without editing it (cascade sweep): one labelled sheet, each cell image and manifest.json. `vary` maps node.prop to a list of values; a list of one value is fixed for every cell (use it for cost props such as sheets or samples). Preview size by default (the output node\'s size is scaled to `size` px long edge); `final` for full size. `data.sheet.file`, `data.cells[].image` and the manifest are absolute paths; each cell carries size, mean brightness and the box of what is not background, so check numbers before opening any picture. Cap 64 cells unless `max`.',
      inputSchema: object({
        graph,
        vary: { type: 'object', description: 'node.prop to an array of values, for example { "close.yaw": [0, 45, 90], "close.pitch": [0, 12] }' },
        node: { type: 'string', description: 'Node whose image goes on the sheet (default: the first varied node)' },
        out: { type: 'string', description: 'Directory for the sheet, cell images and manifest (default .cascade/sweeps/<graph>-<time>)' },
        frame: { type: 'integer' },
        final: { type: 'boolean', description: 'Full size instead of preview' },
        size: { type: 'integer', description: 'Preview long edge in pixels (default 512)' },
        cell: { type: 'integer', description: 'Sheet cell width (default 360; 0 = own size)' },
        columns: { type: 'integer' },
        max: { type: 'integer', description: 'Allow more than 64 cells' },
        noCache: { type: 'boolean', description: 'Cook every node, Cache nodes included; do not read or write the per-node result cache (<graph>.cache). The .cascade-cache stage store stays on: intermediates and paid results are still written there. A node own cache (upres engine master) is not reached: set that node cacheMode=rebuild' },
        timeoutMs: { type: 'number' },
      }, ['graph', 'vary']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'sweep', resolve(args.graph),
          ...Object.entries((args.vary ?? {}) as Record<string, unknown>).map(([key, values]) => `${key}=${(Array.isArray(values) ? values : [values]).map((value) => JSON.stringify(value)).join(',')}`),
          ...(args.node ? ['--node', String(args.node)] : []),
          ...(args.out ? ['--out', resolve(args.out)] : []),
          ...(args.frame !== undefined ? ['--frame', String(args.frame)] : []),
          ...(args.final ? ['--final'] : []),
          ...(args.size ? ['--size', String(args.size)] : []),
          ...(args.cell !== undefined ? ['--cell', String(args.cell)] : []),
          ...(args.columns ? ['--columns', String(args.columns)] : []),
          ...(args.max ? ['--max', String(args.max)] : []),
          ...(args.noCache ? ['--no-cache'] : []),
        ],
        timeoutMs: (args) => args.timeoutMs ?? 30 * 60_000,
      },
    }],
  },
  { name: 'piece', usage: '<piece.ts> [v1] [--detail x,y]',
    summary: 'Last resort, for drawing code existing nodes cannot make: one file of settings and a draw function; make or update its graph, cook, show one sheet, write out/v1',
    section: 'run', handler: 'piece', json: 'envelope', help: 'own', version: 'handler' },
  {
    name: 'look', usage: '<graph-file> [--out <png>] [--frame N] [--cell px] [--max N]',
    summary: 'Cook once and write one review sheet of every image output, labelled by node id',
    section: 'run', handler: 'look', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'look',
      description: 'Cook a graph once and write one review sheet of every image any node made, labelled with node ids (cascade look). `data.sheet.file` is the sheet; `data.images` lists each node\'s file (absolute) with size, mean brightness and the box of what is not background.',
      inputSchema: object({
        graph,
        out: { type: 'string', description: 'Sheet PNG path (default .cascade/looks/<graph>.png)' },
        frame: { type: 'integer' },
        cell: { type: 'integer', description: 'Sheet cell width (default 320; 0 = own size)' },
        columns: { type: 'integer' },
        max: { type: 'integer', description: 'Most images on the sheet (default 36)' },
        timeoutMs: { type: 'number' },
      }, ['graph']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'look', resolve(args.graph),
          ...(args.out ? ['--out', resolve(args.out)] : []),
          ...(args.frame !== undefined ? ['--frame', String(args.frame)] : []),
          ...(args.cell !== undefined ? ['--cell', String(args.cell)] : []),
          ...(args.columns ? ['--columns', String(args.columns)] : []),
          ...(args.max ? ['--max', String(args.max)] : []),
        ],
        timeoutMs: (args) => args.timeoutMs ?? 30 * 60_000,
      },
    }],
  },
  {
    ...lockVerb, name: 'pick', usage: '<ladder-id> <n> [--name <lock name>] [--note ...]', summary: 'Lock variant <n> of a ladder at approval (commit, seed, params, image)',
    mcp: [{
      name: 'pick',
      description: 'Write the lock for variant `variant` of a ladder (cascade pick), from what the ladder recorded, without cooking again. `cascade replay` then reproduces that image.',
      inputSchema: object({
        ladder: { type: 'string' },
        variant: { type: 'integer' },
        name: { type: 'string' },
        note: { type: 'string' },
        supersedes: { type: 'string' },
      }, ['ladder', 'variant']),
      call: {
        kind: 'cli',
        argv: (args, resolve) => [
          'pick', String(args.ladder).endsWith('.json') ? resolve(args.ladder) : args.ladder, String(args.variant), '--project', resolve('.'),
          ...(args.name ? ['--name', args.name] : []),
          ...(args.note ? ['--note', args.note] : []),
          ...(args.supersedes ? ['--supersedes', args.supersedes] : []),
        ],
      },
    }],
  },

  // One of `cascade render --workers`' processes, forked by it with its spec.
  { name: '__render-worker', usage: '<spec>', summary: 'internal', section: 'internal', handler: 'renderWorker', json: 'studio', help: 'own', version: 'handler' },

  // A node's declaration from the installed package (helpCommand.ts).
  {
    name: 'help node', usage: '[<type>] [--category <c>] [--search "<words>"] [--all] [--project <dir>]', summary: 'Print a node type\'s description, category, tags, inputs, props and outputs, or list node types (filter with --category, or --search in plain words, best match first; --all adds client project families)', section: 'agents', handler: 'help', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'node_help',
      description: 'A node type\'s declaration: description, category, tags, inputs, props and outputs with types, defaults and ranges (cascade help node). `type` is a module id or short name; without it, the node types this build and the project know. `category` (load, adjust, mask, composite, layout, type, generate, upscale, export, video, analysis, data, project) or `search` (a plain request such as "scatter dots over a surface", best match first; empty when nothing is close) narrow the list, and also return matching Cascade Commons nodes the project has not added (`commons`, with how to add them): search before writing a node. `all` also shows `project` nodes, hidden by default.',
      inputSchema: object({ type: { type: 'string' }, category: { type: 'string' }, search: { type: 'string' }, all: { type: 'boolean' } }, []),
      call: { kind: 'cli', argv: (args, resolve) => ['help', 'node', ...(args.type ? [String(args.type)] : []), ...(args.category ? ['--category', String(args.category)] : []), ...(args.search ? ['--search', String(args.search)] : []), ...(args.all ? ['--all'] : []), '--project', resolve('.')] },
    }],
  },

  // What a headless run here will find; --fix builds the declared Python environment (doctorCommand.ts).
  {
    name: 'doctor', usage: '[project-directory] [--fix]', summary: 'Check the project\'s Python environment, stage interpreter, ffmpeg and canvas; --fix builds the declared environment', section: 'run', handler: 'doctor', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'doctor',
      description: 'Check what a headless run in the project will find (cascade doctor): the declared Python environment (cascade.json "python"), the stage interpreter, ffmpeg and the canvas. `fix` creates or updates the environment in .cascade-cache/python/venv.',
      inputSchema: object({ fix: { type: 'boolean' } }, []),
      call: { kind: 'cli', argv: (args, resolve) => ['doctor', resolve('.'), ...(args.fix ? ['--fix'] : [])], timeoutMs: () => 30 * 60_000 },
    }],
  },
];

// ---------------------------------------------------------------------------
// Lookups

/**
 * The verb a command line names, or undefined for a project or graph to open
 * in Studio. Two words win over one (`node add` over `node`); a first word
 * that only starts two-word verbs (`graph`, `subnet`) still selects their
 * handler, which reports the usage.
 */
export function verbFor(args: readonly string[]): Verb | undefined {
  const [first, second] = args;
  if (!first) return undefined;
  const two = `${first} ${second ?? ''}`;
  return VERBS.find((verb) => verb.name === two || verb.aliases?.includes(two))
    ?? VERBS.find((verb) => verb.name === first)
    ?? VERBS.find((verb) => verb.name.split(' ')[0] === first);
}

/** True when `args` is a graph editing command. `node <Name>` (scaffold a node module) is not. */
export function isGraphCommand(args: readonly string[]): boolean {
  return verbFor(args)?.handler === 'graph';
}

/** Every option a graph editing verb takes, by kind. `--dry-run` and `--json` go with every one. */
export function graphOptions(): Record<OptionKind, Set<string>> {
  const sets: Record<OptionKind, Set<string>> = { value: new Set(), list: new Set(), flag: new Set(['dry-run', 'json']) };
  for (const verb of VERBS) {
    if (verb.handler !== 'graph') continue;
    for (const [name, kind] of Object.entries(verb.options ?? {})) sets[kind].add(name);
  }
  return sets;
}

/** Every MCP tool with the verb it calls. */
export function mcpTools(): { verb: Verb; tool: McpToolSpec }[] {
  return VERBS.flatMap((verb) => (verb.mcp ?? []).map((tool) => ({ verb, tool })));
}
