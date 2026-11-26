/**
 * The verb-table rows for `params` and `open` (their code is viewCommands.ts).
 * Typed structurally, not as `Verb`, so this file imports nothing from verbs.ts
 * and adds no import cycle; the table checks the shape where it spreads them.
 */

const graph = { type: 'string', description: 'Path to the .cascade file, relative to the project directory' };
const onlyGraph = { type: 'object', properties: { graph }, required: ['graph'], additionalProperties: false };
type Args = Record<string, any>;
type Resolve = (file: string) => string;

export const VIEW_VERBS = [
  {
    name: 'params', usage: '<graph-file> [--json]', summary: 'Published parameters and each node\'s stored props in chain order, without cooking (for a viewer)',
    section: 'run', handler: 'view', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'params',
      description: 'A graph\'s parameters as data (cascade params): the editor-published parameters with current values, then every top-level node in chain order (source to output) with its stored props. Does not cook. Cairn draws this beside a render.',
      inputSchema: onlyGraph,
      call: { kind: 'cli', argv: (args: Args, resolve: Resolve) => ['params', resolve(args.graph)] },
    }],
  },
  {
    name: 'open', usage: '<graph-file> [--node <id>] [--frame <n>] [--no-open] [--json]', summary: 'Start Studio for the graph\'s folder if needed and open it on that graph',
    section: 'studio', handler: 'view', json: 'keep', help: 'own', version: 'handler',
    mcp: [{
      name: 'open',
      description: 'Open a graph in Studio (cascade open): starts the project\'s managed Studio if it is not running and returns `url`, which opens that graph in the full editor. The browser is not launched from here.',
      inputSchema: {
        type: 'object',
        properties: {
          graph,
          node: { type: 'string', description: 'Node id (or subnet path such as /sub/blur1) to select, centre on and show in the viewer' },
          frame: { type: 'number', description: 'Timeline frame to seek to' },
        },
        required: ['graph'],
        additionalProperties: false,
      },
      call: {
        kind: 'cli',
        argv: (args: Args, resolve: Resolve) => [
          'open', resolve(args.graph),
          ...(args.node ? ['--node', String(args.node)] : []),
          ...(args.frame !== undefined ? ['--frame', String(args.frame)] : []),
          '--no-open',
        ],
      },
    }],
  },
] as const;
