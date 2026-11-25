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
 * (`tests/cli-verbs.test.ts` checks the docs).
 *
 * This file is on every command's start-up path: it must not import anything
 * heavier than a type. Handlers are loaded when their verb runs.
 */

import type { GraphEditOperation } from '../../packages/runtime/src/edit/index.js';
import { VIEW_VERBS } from './viewVerbs.js';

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
  | 'doctor'; // doctorCommand.ts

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
  /** Graph editing verbs: the command line as one edit operation. */
  readonly operation?: (operands: readonly string[], parsed: ParsedArguments) => GraphEditOperation;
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
  { ...studio, name: 'node', usage: '<Name> [project-directory]', summary: 'Create a deterministic custom node', json: 'envelope' },
  { ...studio, name: 'projects', usage: '[directory]', summary: 'Show or set the default projects directory', json: 'envelope' },
  { ...studio, name: 'serve', usage: 'start|stop|restart|status|logs|install [project] [options]', summary: 'Run Studio as a managed background service (cascade serve help)', json: 'keep', help: 'own', version: 'handler' },

  // Running
  {
    ...runVerb, name: 'run', usage: '<graph-file> [options]', summary: 'Execute a graph file', json: 'keep',
    mcp: [
      {
        name: 'cook',
        description: 'Run a graph headlessly, optionally only the given node (cascade run). `data.images` lists each image output\'s file; `out` copies them there as <node>[.<port>].<ext>, `outNodes` adds mid-graph nodes.',
        inputSchema: object({ graph, node: { type: 'string' }, out: { type: 'string', description: 'Directory to save image outputs to, project-relative' }, outNodes, env, timeoutMs: { type: 'number' } }, ['graph']),
        call: {
          kind: 'cli',
          argv: (args, resolve) => [
            'run', resolve(args.graph),
            ...(args.node ? ['--node', args.node] : []),
            ...(args.out ? ['--out', resolve(args.out)] : []),
            ...(args.outNodes ?? []).flatMap((node: string) => ['--out-node', node]),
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
            ...envArgs(args),
          ],
          timeoutMs: (args) => args.timeoutMs ?? 30 * 60_000,
        },
      },
    ],
  },
  { name: 'render', usage: '<graph-file> [--frames <range>] [--node <id>] [--workers N] [--final] [--prores]', summary: 'Render an animation across worker processes, then a preview video (cascade render --help)', section: 'run', handler: 'render', json: 'keep', help: 'own', version: 'handler' },
  { ...runVerb, name: 'validate', usage: '<graph-file> [options]', summary: 'Validate a graph file without executing', json: 'envelope' },
  {
    ...runVerb, name: 'check', usage: '<graph-file> [options]', summary: 'Statically check node definitions, types, and graph structure', json: 'envelope',
    mcp: [{
      name: 'check',
      description: 'Statically check a graph: node definitions, port types and the host capabilities a run needs (cascade check).',
      inputSchema: object({ graph, strict: { type: 'boolean' } }, ['graph']),
      call: { kind: 'cli', argv: (args, resolve) => ['check', resolve(args.graph), ...(args.strict ? ['--strict'] : [])] },
    }],
  },
  {
    ...runVerb, name: 'inspect', usage: '<graph-file>', summary: 'Print a machine-readable graph and node-definition summary', json: 'envelope',
    mcp: [{
      name: 'inspect',
      description: 'Every node with its classification and full definition (cascade inspect).',
      inputSchema: object({ graph }, ['graph']),
      call: { kind: 'cli', argv: (args, resolve) => ['inspect', resolve(args.graph)] },
    }],
  },
  ...VIEW_VERBS,
  { name: 'parity', usage: '<graph-file> [--node <id>] [--seed N] [--tolerance N] [--no-studio]', summary: 'Cook headless twice and through Studio\'s path; report per-node differences', section: 'run', handler: 'parity', json: 'keep', help: 'main', version: 'handler' },

  // Sharing
  { name: 'build', usage: '<graph-file> --out <new-directory> [--asset <file>]...', summary: 'Export a standalone browser player for static hosting or embedding', section: 'share', handler: 'build', json: 'envelope', help: 'main', version: 'handler' },
  {
    ...editorVerb, name: 'export', usage: '<graph-file> (--plan | --out <dir>) [--deploy vercel]', summary: 'Export the graph\'s published editor as a static site (doc/EDITOR_EXPORT.md)',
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
  {
    ...graphVerb, name: 'graph list', usage: '[directory]', summary: 'Every .cascade under a directory, with node and wire counts',
    mcp: [{
      name: 'graph_list',
      description: 'List the .cascade graphs in the project (or a subdirectory), with node and wire counts.',
      inputSchema: object({ directory: { type: 'string' } }),
      call: { kind: 'graph', argv: (args, resolve) => ['graph', 'list', resolve(args.directory ?? '.')] },
    }],
  },
  {
    ...graphVerb, name: 'node add', usage: '<graph> <type> [--name <id>] [--in <subnet>] [--set k=v]... [--at x,y] [--comment <text>]', summary: 'Add a node by module id or short name',
    options: { name: 'value', in: 'value', set: 'list', at: 'value', comment: 'value' },
    operation: (operands, { values, lists }) => {
      const module = required(operands[0], 'cascade node add <graph> <type>');
      const set = Object.fromEntries((lists.set ?? []).map((pair) => splitPair(pair, '--set', '=')));
      return {
        op: 'node.add',
        module,
        ...(values.name ? { id: values.name } : {}),
        ...(values.in ? { in: values.in } : {}),
        ...(values.at ? { position: point(values.at) } : {}),
        ...(values.comment ? { comment: values.comment } : {}),
        ...(Object.keys(set).length ? { set, fromText: true } : {}),
      };
    },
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
    operation: (operands, { flags }) => ({ op: 'node.remove', id: required(operands[0], 'cascade node rm <graph> <node>'), recursive: flags.has('recursive') }),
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
    operation: (operands, { values }) => ({
      op: 'node.move', nodes: nonEmpty(operands, 'cascade node move <graph> <node>... [--to <subnet|root>] [--at x,y]'),
      ...(values.to ? { to: values.to } : {}), ...(values.at ? { position: point(values.at) } : {}),
    }),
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
  {
    ...graphVerb, name: 'connect', usage: '<graph> <node.output> <node.input> [--no-layout]', summary: 'Wire two ports',
    options: { 'no-layout': 'flag' },
    operation: (operands, { flags }) => ({
      op: 'connect',
      from: required(operands[0], 'cascade connect <graph> <node.output> <node.input>'),
      to: required(operands[1], 'cascade connect <graph> <node.output> <node.input>'),
      ...(flags.has('no-layout') ? { layout: false } : {}),
    }),
    mcp: [{
      name: 'connect',
      description: 'Wire node.output to node.input. A port name may be omitted when the node has only one on that side. An input already fed is rewired. A node wired for the first time is moved next to its neighbour unless `layout` is false.',
      inputSchema: object({ graph, from: { type: 'string' }, to: { type: 'string' }, layout: { type: 'boolean' }, dryRun }, ['graph', 'from', 'to']),
      call: edit((args) => ({ op: 'connect', from: args.from, to: args.to, ...(args.layout === false ? { layout: false } : {}) })),
    }],
  },
  {
    ...graphVerb, name: 'disconnect', usage: '<graph> <node.output> <node.input> | <node.input>', summary: 'Remove a wire',
    operation: (operands) => operands[1]
      ? { op: 'disconnect', from: operands[0]!, to: operands[1] }
      : { op: 'disconnect', to: required(operands[0], 'cascade disconnect <graph> <node.output> <node.input>') },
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
    operation: (operands, { values, lists, flags }) => {
      const target = required(operands[0], 'cascade set <graph> <node.param> <value>');
      const keys = (lists.key ?? []).map((pair) => {
        const [frame, value] = splitPair(pair, '--key', '=');
        return { frame: Number(frame), value: Number(value) };
      });
      const operation: GraphEditOperation = {
        op: 'set',
        target,
        ...(operands[1] !== undefined ? { value: operands[1], fromText: true } : {}),
        ...(values.expr !== undefined ? { expression: values.expr } : {}),
        ...(flags.has('clear-expr') ? { expression: null } : {}),
        ...(keys.length ? { keys } : {}),
        ...(lists['remove-key']?.length ? { removeKeys: lists['remove-key'].map(Number) } : {}),
        ...(values.interp ? { interpolation: interpolation(values.interp) } : {}),
        ...(flags.has('unset') ? { unset: true } : {}),
      };
      if (Object.keys(operation).length === 2) throw new Error('cascade set needs a value, --expr, --clear-expr, --key, --remove-key or --unset');
      return operation;
    },
    mcp: [{
      name: 'set',
      description: 'Set node.param: a value (JSON, checked against the declared type), an expression (null removes it), keyframes, or `unset` to return to the default. A value equal to the default is not stored.',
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
        return { op: 'set', ...change } as GraphEditOperation;
      }),
    }],
  },
  {
    ...graphVerb, name: 'subnet create', usage: '<graph> <node>... [--name <id>] [--label <text>]', summary: 'Group sibling nodes into a subnet',
    options: { name: 'value', label: 'value' },
    operation: (operands, { values }) => ({
      op: 'subnet.create',
      nodes: nonEmpty(operands, 'cascade subnet create <graph> <node>...'),
      ...(values.name ? { id: values.name } : {}),
      ...(values.label ? { label: values.label } : {}),
    }),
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
    operation: (operands, { values }) => ({ op: 'subnet.move', nodes: nonEmpty(operands, 'cascade subnet move <graph> <node>... --to <subnet|root>'), to: required(values.to, '--to <subnet|root>') }),
    mcp: [{
      name: 'subnet_move',
      description: 'Move sibling nodes into another subnet, or to "root", rewiring through the subnet boundaries on the way.',
      inputSchema: object({ graph, nodes: { type: 'array', items: { type: 'string' } }, to: { type: 'string' }, dryRun }, ['graph', 'nodes', 'to']),
      call: edit((args) => ({ op: 'subnet.move', nodes: args.nodes, to: args.to })),
    }],
  },
  {
    ...graphVerb, name: 'subnet dissolve', usage: '<graph> <subnet>', summary: 'Lift a subnet\'s nodes back out and remove it',
    operation: (operands) => ({ op: 'subnet.dissolve', id: required(operands[0], 'cascade subnet dissolve <graph> <subnet>') }),
    mcp: [{
      name: 'subnet_dissolve',
      description: 'Lift a subnet\'s nodes back into its parent and remove the subnet.',
      inputSchema: object({ graph, id: { type: 'string' }, dryRun }, ['graph', 'id']),
      call: edit((args) => ({ op: 'subnet.dissolve', id: args.id })),
    }],
  },
  {
    ...graphVerb, name: 'edit', usage: '<graph> <operations.json | ->      apply a batch, all or nothing', summary: 'Apply a batch of operations, all or nothing',
    mcp: [{
      name: 'edit',
      description: 'Apply several operations at once, all or nothing. Each is { "op": "node.add" | "node.remove" | "node.move" | "connect" | "disconnect" | "set" | "subnet.create" | "subnet.move" | "subnet.dissolve", ... } with the fields of the matching tool (node.add takes `module` and `in`).',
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
    name: 'help node', usage: '[<type>] [--project <dir>]', summary: 'Print a node type\'s inputs, props, outputs and description, or list every node type', section: 'agents', handler: 'help', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'node_help',
      description: 'A node type\'s declaration: inputs, props and outputs with types, defaults and ranges, and its description (cascade help node). `type` is a module id or short name; without it, every node type this build and the project know.',
      inputSchema: object({ type: { type: 'string' } }, []),
      call: { kind: 'cli', argv: (args, resolve) => ['help', 'node', ...(args.type ? [String(args.type)] : []), '--project', resolve('.')] },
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

// ---------------------------------------------------------------------------
// Help

const usageLine = (verb: Verb) => `  cascade ${verb.name}${verb.usage ? ` ${verb.usage}` : ''}`;

export function graphCommandsHelp(): string {
  return `
Graph editing (every command takes --json; edits take --dry-run):
${VERBS.filter((verb) => verb.section === 'graph').map(usageLine).join('\n')}
`;
}

export function mainHelp(): string {
  const listed = VERBS.filter((verb) => verb.section !== 'internal');
  const before = listed.filter((verb) => verb.section !== 'graph' && verb.section !== 'locks' && verb.name !== 'parity');
  const after = listed.filter((verb) => verb.section === 'locks' || verb.name === 'parity');
  const summaries = listed.filter((verb) => verb.section !== 'graph');
  const width = Math.max(...summaries.map((verb) => verb.name.length)) + 2;
  return `
Cascade Graph Execution CLI

Usage:
  cascade [project-directory | graph-file] [Studio options]
${before.map(usageLine).join('\n')}
${graphCommandsHelp()}
${after.map(usageLine).join('\n')}

Commands:
${summaries.map((verb) => `  ${verb.name.padEnd(width)}${verb.summary}`).join('\n')}

Options:
  --host <address>         Bind Studio to an address or hostname
  --port <number>          Bind Studio HTTP to an explicit port
  --trusted-host <name>    Allow an exact remote browser hostname (repeatable)
  --fallback-host <addr>   Bind this instead when --host does not resolve or is
                           not on this machine (repeatable; default 127.0.0.1).
                           The preferred host is retried and rebound when it returns
  --no-open                Do not open Studio in a browser
  --node <id>        Render only this node's output. Repeatable.
  --entry-node <id>  Older spelling of --node, single valued
  --frames <range>   Render a frame sequence: 1-100, 1-100x2 (step), 42, or
                     timeline (the range saved with the graph)
  --fps <number>     Frame rate to evaluate the range at (default: the graph's timeline fps)
  --mp4 <file>       After --frames, encode the sequence as H.264 yuv420p (needs ffmpeg)
  --crf <n>          Quality for --mp4, 0-51, lower is better (default 18)
  --out <dir>        Save image outputs here, project-relative or absolute: the
                     sequence with --frames (default: renders), else the still
  --out-node <id>    Also save this (mid-graph) node's image outputs. Repeatable.
  --env NAME=value   Set a variable for the run and its Python stages. Repeatable.
  --json             Print one { ok, data, warnings } envelope (any command)
  --seed <n>         Cook with this graph seed instead of the document's
  --fresh            With --frames, cook every node on every frame (default: only what the frame changed)
  --timeout <ms>     Bound a run in a supervised child process (exit 124 on timeout)
  --validate-only   Validate only (same as 'validate' command)
  --strict          Fail when a node names a module with no file (default: warn)
  --verbose, -v      Show verbose output
  --version          Show version
  --help, -h         Show this help message

Examples:
  cascade .
  cascade . --host KURO --port 3030
  cascade new my-artwork
  cascade node Multiply ./my-artwork
  cascade run graph.cascade
  cascade run graph.cascade --entry-node node_123
  cascade validate graph.cascade
  cascade run graph.cascade --frames 1-100
  cascade run graph.cascade --frames 1-100x2 --fps 25 --out frames
  cascade run graph.cascade --verbose

A frame sequence is written as <out>/<node id>.<frame>.<ext> — one file per
image output nothing downstream consumes (a Null passing an image counts), or
per output of --node, plus those of each --out-node. A node with several image
outputs adds the port: <node id>.<port>.<frame>.<ext>. Without --frames, --out
writes <out>/<node id>[.<port>].<ext>, and run --json lists every image output
in data.images either way.

Every run writes a trace to .cascade/runs/: each node's time and every Python
stage call with its cache key and state (hit, miss, off), and what each node
and its stages printed while it cooked (also in run --json as data.logs). A
failed run writes its trace too, and names it in the error. --verbose prints
the stage lines as they happen.
`;
}

// ---------------------------------------------------------------------------
// Argument helpers for the operations above

function required(value: string | undefined, usage: string): string {
  if (!value) throw new Error(`usage: ${usage}`);
  return value;
}

function nonEmpty(values: readonly string[], usage: string): string[] {
  if (!values.length) throw new Error(`usage: ${usage}`);
  return [...values];
}

function splitPair(pair: string, flag: string, separator: string): [string, string] {
  const at = pair.indexOf(separator);
  if (at <= 0) throw new Error(`${flag} takes name${separator}value (got "${pair}")`);
  return [pair.slice(0, at), pair.slice(at + 1)];
}

function point(text: string): { x: number; y: number } {
  const [x, y] = text.split(',').map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`--at takes x,y (got "${text}")`);
  return { x: x!, y: y! };
}

function interpolation(text: string): 'constant' | 'linear' | 'smooth' {
  if (text === 'constant' || text === 'linear' || text === 'smooth') return text;
  throw new Error(`--interp is constant, linear or smooth (got "${text}")`);
}
