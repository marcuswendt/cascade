import type { DefinitionNodeRegistration } from "../../types.js";

const switchDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Switch",
  description: "Selects one input by index",
  category: "data",
  tags: ["choose", "select", "branch", "route", "either or"],
  icon: "GitBranch",
  inputs: {
    inputs: { kind: "data", type: "any", variadic: true },
  },
  outputs: {
    output: { kind: "data", type: "any" },
  },
  props: {
    index: { type: "int", default: 0, min: 0, step: 1, description: "Which input to pass on, counting from 0." },
  },
} as const;

const mergeDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Merge",
  description: "Collects inputs into an array",
  category: "data",
  tags: ["array", "collect", "list", "combine"],
  icon: "GitMerge",
  inputs: {
    inputs: { kind: "data", type: "any", variadic: true },
  },
  outputs: {
    output: { kind: "data", type: "array" },
  },
  props: {
    append: { type: "bool", default: false, description: "Add the inputs to the end of an incoming array instead of starting a new one." },
  },
} as const;

const selectDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Select",
  description: "Selects an array item by index",
  category: "data",
  tags: ["array", "item", "index", "pick"],
  icon: "ListFilter",
  inputs: {
    array: { kind: "data", type: "array", default: [] },
  },
  outputs: {
    item: { kind: "data", type: "any" },
    count: { kind: "data", type: "int" },
  },
  props: {
    index: { type: "int", default: 0, min: 0, step: 1, description: "Which item to take, counting from 0." },
    wrap: { type: "bool", default: true, description: "Count past the end back round to the start instead of clamping to the last item." },
  },
} as const;

const nullDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Null",
  description: "Passes its input through unchanged",
  category: "data",
  tags: ["passthrough", "output", "marker", "reroute"],
  icon: "Circle",
  inputs: {
    input: { kind: "data", type: "any", default: null },
  },
  outputs: {
    output: { kind: "data", type: "any" },
  },
} as const;

/**
 * `cascade.core.Frozen` — a snapshot standing in for a live data source.
 *
 * `cascade export` writes one in place of a node the author froze with
 * `cascade freeze`: the chosen fields of that node's output, and nothing else.
 * It has no inputs, so nothing upstream of a frozen source ships.
 */
const frozenDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Frozen",
  description: "Emits a frozen snapshot of a data source's chosen values",
  category: "data",
  tags: ["snapshot", "freeze", "cache", "static"],
  icon: "Snowflake",
  outputs: {
    value: { kind: "data", type: "any" },
  },
  props: {
    value: { type: "any", default: null, description: "The frozen value; set when a source is frozen." },
  },
} as const;

export const frozenRegistration: DefinitionNodeRegistration<typeof frozenDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Frozen",
  definition: frozenDefinition,
  loadExecute: async () => ({ outputs, props }) => {
    outputs.value.set(props.value);
  },
};

/**
 * `cascade.core.Cache` — stores the value reaching it on disk, beside the graph,
 * and on a later run reads it back instead of cooking everything upstream.
 *
 * The runtime supplies the behaviour (see `nodeCache.ts` and `executeRun`),
 * because a hit has to skip nodes that are not this node's: the execute here
 * only passes the value through, which is what a miss and a host without a
 * store both want. Entries live in `<graph>.cache/<node-id>/<key>/` with a
 * `manifest.json` naming the input files, their hashes, the modules, the cost
 * and the parent caches, so caches layer and `cascade cache clear --tree`
 * follows them.
 */
const cacheDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Cache",
  description: "Keeps the value on disk beside the graph; a later run skips everything upstream",
  category: "data",
  tags: ["cache", "store", "freeze", "skip", "expensive"],
  icon: "Database",
  inputs: {
    value: { kind: "data", type: "any", default: null },
  },
  outputs: {
    value: { kind: "data", type: "any", description: "The stored value on a hit, the incoming value otherwise." },
    cache: { kind: "data", type: "any", description: "Status: state (hit, computed, rebuilt, uncacheable, off), cached, key, path, bytes, created, seconds." },
  },
  props: {
    mode: {
      type: "string",
      default: "auto",
      label: "Mode",
      description: "auto: read on a hit, compute and store on a miss. read-only: never compute, error on a miss. rebuild: compute and overwrite.",
      control: "select",
      options: [
        { value: "auto", label: "Auto" },
        { value: "read-only", label: "Read only" },
        { value: "rebuild", label: "Rebuild" },
      ],
    },
    protect: {
      type: "bool",
      default: false,
      label: "Protect",
      description: "Keep this entry when `cascade cache clear` runs, unless forced. Set it for a paid or slow chain.",
    },
  },
} as const;

export const cacheRegistration: DefinitionNodeRegistration<typeof cacheDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Cache",
  definition: cacheDefinition,
  loadExecute: async () => ({ inputs, outputs }) => {
    outputs.value.set(inputs.value);
    outputs.cache.set({ state: "off", cached: false });
  },
};

export const switchRegistration: DefinitionNodeRegistration<typeof switchDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Switch",
  definition: switchDefinition,
  loadExecute: async () => ({ inputs, outputs, props }) => {
    const values = inputs.inputs;
    if (!values.length) {
      outputs.output.set(null);
      return;
    }
    const index = Math.max(0, Math.min(props.index, values.length - 1));
    outputs.output.set(values[index]);
  },
};

export const mergeRegistration: DefinitionNodeRegistration<typeof mergeDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Merge",
  definition: mergeDefinition,
  loadExecute: async () => ({ inputs, outputs, props }) => {
    const values = inputs.inputs.filter((value) => value !== null);
    outputs.output.set(
      props.append && Array.isArray(values[0])
        ? [...values[0], ...values.slice(1)]
        : values,
    );
  },
};

export const selectRegistration: DefinitionNodeRegistration<typeof selectDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Select",
  definition: selectDefinition,
  loadExecute: async () => ({ inputs, outputs, props }) => {
    const count = inputs.array.length;
    outputs.count.set(count);
    if (!count) {
      outputs.item.set(null);
      return;
    }
    const index = props.wrap
      ? ((props.index % count) + count) % count
      : Math.max(0, Math.min(props.index, count - 1));
    outputs.item.set(inputs.array[index]);
  },
};

export const nullRegistration: DefinitionNodeRegistration<typeof nullDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Null",
  definition: nullDefinition,
  loadExecute: async () => ({ inputs, outputs }) => {
    outputs.output.set(inputs.input);
  },
};
