/**
 * `cascade --help`: the text built from the verb table.
 *
 * Kept out of verbs.ts (which is on every command's start-up path) and loaded
 * only when help is printed.
 */

import { VERBS, type Verb } from './verbs.js';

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
  --https                  Serve Studio over https (needs --tls-cert and --tls-key);
                           a secure context gives a remote browser wasm-vips
  --tls-cert <file>        PEM certificate for --https (tailscale cert writes one)
  --tls-key <file>         PEM private key for --https
  --editor-origin <origin> Let an exported editor at this exact origin hand its
                           session to Studio ("Open Studio"; repeatable)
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
  --live             With --out on a one-frame cook, also keep <out>/live.png and live.json for a
                     watcher (a Cairn job registered with --live <out>); on whenever CAIRN_JOB is set
  --env NAME=value   Set a variable for the run and its Python stages. Repeatable.
  --json             Print one { ok, data, warnings } envelope (any command)
  --seed <n>         Cook with this graph seed instead of the document's
  --fresh            With --frames, cook every node on every frame (default: only what the frame changed)
  --no-cache         Cook every node, Cache nodes included: do not read or write the per-node cache beside the graph (<graph>.cache, 20 GB cap; cascade cache ls|clear). Not a node's own cache (upres: set its cacheMode=rebuild).
                     .cascade-cache/ is a different store and is still written: the run's working images and what
                     gen/upres/video nodes download or encode (paid results are never dropped). Python stage
                     calls keep their own cache (.cascade/cache/stages): set CASCADE_STAGE_CACHE=off to skip it
  --gpu-runs         Cook chains of image nodes (Levels, Invert, Curves, Blur, Composite) as one GPU run on Dawn:
                     one upload, one readback. Within 2 of libvips per byte (lookups exact); libvips stays the
                     default and the fallback (opt-in; see doc/HEADLESS_GPU.md)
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

Node libraries: core, geo, math, pop, scene, image and assert are always on.
The optional audio, anim, video and gen libraries load only when cascade.json lists
them ("libraries": ["video"]); cascade check fails on a node from one that is
not declared.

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
