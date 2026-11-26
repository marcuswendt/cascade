import type { DefinitionNodeRegistration } from "../../types.js";

const switchDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Switch",
  description: "Selects one input by index",
  category: "data",
  tags: ["choose", "select", "branch", "route"],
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
