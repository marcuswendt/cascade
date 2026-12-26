import { builtinNodeRegistrations } from "../dist/builtins/index.js";

/** What volume-nodes.test.mjs and packed-nodes.test.mjs share: the nodes to decide about, and how to run one. */

/** Values pass through these, or are numbers; what a geometry holds is not checked. */
export const UNGATED = [
  "core.Input", "core.Output", "core.Switch", "core.Merge", "core.Null", "core.Pack",
  "core.Feedback", "core.Previous", "core.Cache", "core.Thread",
  "math.Binary", "math.Unary", "math.Clamp", "math.Mix", "assert.Equals",
];

export const shortName = ({ moduleId }) => moduleId.replace("cascade.", "");

export function portsTaking(registration, ...types) {
  return Object.entries(registration.definition.inputs ?? {})
    .filter(([, port]) => [port.type, ...(port.alsoAccepts ?? [])].some((type) => types.includes(type)))
    .map(([name]) => name);
}

export const takers = builtinNodeRegistrations.filter((item) => portsTaking(item, "geometry", "scene", "any").length > 0);
export const defaults = (entries = {}) => Object.fromEntries(Object.entries(entries).map(([name, item]) => [name, item.default]));

/** Cook a node on its defaults and the given inputs and props, and return what it wrote. */
export async function cook({ definition, loadExecute }, inputs, props = {}) {
  const execute = await loadExecute("server");
  const written = {};
  await execute({
    nodeId: "node",
    inputs: { ...defaults(definition.inputs), ...inputs },
    props: { ...defaults(definition.props), ...props },
    outputs: new Proxy({}, { get: (_, port) => ({ set: (value) => (written[port] = value) }) }),
    each: async (pieces) => pieces,
    signal: { aborted: false },
  });
  return written;
}
