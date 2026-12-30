# MCP server

`cascade mcp [project-directory]` serves the CLI as MCP tools over stdio, so an agent calls `set` instead of shelling out and parsing text. The tools are the CLI's commands under the same names, and every result is the same `--json` envelope (`{ ok, data, warnings }`, or `{ ok: false, error, warnings }` with `isError` set). Graph paths are relative to the project directory and may not leave it.

## Set it up in Claude Code

From the project directory:

```sh
claude mcp add cascade -- npx --no-install cascade mcp .
```

Or in the project's `.mcp.json`, so every session in the project has it:

```json
{
  "mcpServers": {
    "cascade": { "command": "npx", "args": ["--no-install", "cascade", "mcp", "."] }
  }
}
```

With a global install (`npm i -g @field/cascade`), use `"command": "cascade", "args": ["mcp", "."]`. The tools then appear as `mcp__cascade__set`, `mcp__cascade__render` and so on.

## Tools

| Tool | CLI equivalent |
| --- | --- |
| `graph_list`, `graph_read`, `graph_create` | `cascade graph list \| read \| create` |
| `graph_layout` | `cascade graph layout` (`in`, `pinned`, `dryRun`) |
| `node_add`, `node_move`, `node_remove` | `cascade node add \| move \| rm` |
| `node_color` | `cascade node color` |
| `node_caption` | `cascade node caption` (`side`: `below` or `right`) |
| `annotation_add`, `annotation_set`, `annotation_remove` | `cascade annotation add \| set \| rm` |
| `connect`, `disconnect` | `cascade connect \| disconnect` |
| `set` | `cascade set` (value, `expression`, `keys`, `removeKeys`, `interpolation`, `unset`) |
| `subnet_create`, `subnet_move`, `subnet_dissolve` | `cascade subnet create \| move \| dissolve` |
| `edit` | `cascade edit` (a batch of operations, all or nothing) |
| `check`, `inspect` | `cascade check \| inspect`; `check` returns the layout score in `data.layout` |
| `cook` | `cascade run <graph> [--node <id>] [--out] [--out-node]… [--no-cache] [--gpu-runs]`; `outNodes`, `noCache` (cooks every node, Cache nodes included: skips `<graph>.cache` only; the `.cascade-cache` stage store stays on), `gpuRuns`. Returns `data.outputs` (`{ node: { port: value } }`, see CLI_REFERENCE "Outputs as data"); a graph that cannot run fails at once with preflight codes. |
| `render` | `cascade run <graph> --frames … [--fps] [--out] [--node]… [--out-node]… [--scene] [--no-cache] [--gpu-runs]` |
| `export` | `cascade export <graph> --plan \| --out <dir>` |
| `share` | `cascade share <graph \| directory> [--name] [--scope] [--protected]` (deploys; `data.url` is the link) |
| `cache` | `cascade cache ls\|clear <graph> [node]` |
| `lock`, `replay`, `locks` | `cascade lock <graph> <node> --name`, `cascade replay <id> [--live]`, `cascade locks` |
| `return` | `cascade return <lock> --asset <id> [--prompt]`: replays the lock, then `cairn assets version <asset> --file <render> --graph <graph> --lock <lock>`. `data.replay` is match or mismatch. |
| `params` | `cascade params <graph>`: the published editor parameters with current values, then each node in chain order with its stored props; does not cook. What Cairn draws beside a render. |
| `open` | `cascade open <graph>`: starts the project's managed Studio if needed and returns `url` (`/?graph=<file>`) that opens that graph in the full editor. Optional `lock` (an id made from this graph) opens on that lock's node and adds `&lock=`. Optional `node` (id or subnet path) and `frame` add `&node=` and `&frame=`: Studio selects and centres that node, shows it in the viewer and seeks the timeline. The tool never launches a browser. |
| `sweep` | `cascade sweep <graph> <node>.<prop>=a,b,c ...`; `vary` is `{ "node.prop": [a, b, c] }`, plus `node`, `out`, `frame`, `final`, `size`, `cell`, `columns`, `max`. Returns `data.sheet.file`, `data.cells[]` (image, size, mean, box) and the manifest path. |
| `look` | `cascade look <graph>`; `out`, `frame`, `cell`, `columns`, `max`. Returns `data.sheet.file` and `data.images[]` per node. |
| `ladder`, `pick` | `cascade ladder <graph> <node> --name --vary node.prop=a,b,c \| --seeds a,b,c` (`vary` is `{ "node.prop": [a, b, c] }`; `cairn`, an absolute vault directory, returns `data.cairnChoice`, a tap-to-pick card for the Cairn chat: see [Picking in Cairn](CLI_REFERENCE.md#picking-a-ladder-variant-in-cairn)), `cascade pick <ladder> <n>` (on "Picked: … (pick:<id>:<n>)", `ladder` <id>, `variant` <n>) |
| `node_help` | `cascade help node [<type>] [--category <c>] [--search "<words>"] [--all]` (a node type's declaration; without a type, the node list, filtered by `category` or `search`; `all` adds the hidden client project families; a filtered list also returns `commons`: matching Cascade Commons nodes not added yet, and how to add them) |
| `doctor` | `cascade doctor [--fix]` (Python environment, stage interpreter, ffmpeg, canvas; `fix` builds the environment) |

The editing tools take `dryRun`. Reads and edits run inside the server through the same functions the CLI commands call. Cooking, rendering, checking, exporting and the lock tools run `cascade <command> --json` as one child process each, so a long render leaves nothing behind in the server and returns exactly what the CLI would print. Calls run one at a time, so two edits to one file never interleave.

Each tool is an `mcp` entry on its command's row in `src/cli/verbs.ts`, with its description and input schema, so a tool cannot name a command this build does not have (`tests/cli-verbs.test.ts` checks every tool against the table and this page).

## A session

```text
graph_read   { "graph": "index.cascade" }
node_add     { "graph": "index.cascade", "type": "Transform", "set": { "rotate": 0.4 } }
connect      { "graph": "index.cascade", "from": "motif.output_0", "to": "transform.geometry" }
set          { "graph": "index.cascade", "target": "render.opacity", "keys": [{ "frame": 1, "value": 0.25 }, { "frame": 48, "value": 1 }] }
render       { "graph": "index.cascade", "frames": "1-48", "out": "renders/check" }
```

See `doc/CLI_REFERENCE.md` for what each operation guarantees about diffs, placement and subnet boundaries.

## Another project, per call

Every tool takes an optional `project`: the project directory for that call, absolute or relative to the directory the server was started in. Without it nothing changes. With it, the call's paths (`graph`, `out`, `scene`, `directory`) resolve against that project and may not leave it, and `cook`, `render`, `check` and the others run their CLI child there. So one server started in `commons` can edit and render a sketch next to it:

```text
graph_read { "project": "/Users/me/Documents/Cascade/cloud-volumes", "graph": "index.cascade" }
cook       { "project": "../cloud-volumes", "graph": "index.cascade", "out": "renders/check" }
```

A `project` that is not a directory is refused.
