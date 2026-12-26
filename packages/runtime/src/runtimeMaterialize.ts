import { LOOP_END_MODULE } from "./loopLayout.js";
import {
  bundleSchemasCompatible,
  canConnectTypes,
  Color,
  type CascadeType,
  type NodeDefinition,
} from "@cascade/contracts";
import { inputValue, misuse, runtimeValue, snapshot } from "./runtimeValues.js";
import { deserializeChannel, isEmptyChannel } from "./animation/channel.js";
import { isBoundProp } from "./params/index.js";
import type { PropBinding } from "./params/index.js";
import type { RuntimeConnection, RuntimeNode } from "./runtimeTypes.js";
import { inputName, outputName, variadicInputName } from "./runtimeTopology.js";
import type {
  CascadeDocumentConnection,
  CascadeDocumentNode,
  DefinitionNodeRegistration,
  NodeRegistration,
} from "./types.js";

export function materialize(
  authored: CascadeDocumentNode,
  registration: DefinitionNodeRegistration,
): RuntimeNode {
  const inputs: Record<string, unknown> = {};
  const props: Record<string, unknown> = {};
  for (const [name, definition] of Object.entries(
    registration.definition.inputs ?? {},
  ))
    if (definition.kind === "data" && "default" in definition)
      inputs[name] = runtimeValue(
        definition.default,
        definition.type,
        false,
        `${authored.id}.${name}`,
      );
  if (Array.isArray(authored.inputs))
    for (const saved of authored.inputs) {
      const definition = registration.definition.inputs?.[saved.name];
      if (definition?.kind === "data") {
        inputs[saved.name] = inputValue(
          "defaultValue" in saved ? saved.defaultValue : saved.value,
          definition,
          `${authored.id}.${saved.name}`,
        );
      }
    }
  else if (authored.inputs)
    for (const [name, saved] of Object.entries(authored.inputs)) {
      const definition = registration.definition.inputs?.[name];
      if (definition?.kind === "data")
        inputs[name] = inputValue(
          saved,
          definition,
          `${authored.id}.${name}`,
        );
    }
  for (const [name, definition] of Object.entries(
    registration.definition.props ?? {},
  ))
    props[name] = runtimeValue(
      definition.default,
      definition.type,
      false,
      `${authored.id}.${name}`,
    );
  /**
   * `props` is a map and `params` was a list, and a migration that changes the
   * key without changing the shape leaves an array here.
   *
   * Fatal, and the reason is what it costs: `Object.entries` of an array gives
   * keys `"0"`, `"1"`, which match no declared prop, so **every authored value
   * is dropped and every signal stays green.** Measured on 2026-09-08 —
   * preflight empty, the prop back at its default, `cascade run` reporting
   * `completed`. `cloud-plots` rendered a whole picture against no moment and
   * was reported as working on the strength of an exit code.
   *
   * An error rather than a warning, unlike a leftover under `params`: that is a
   * real state an unconverted sketch is legitimately in and must keep
   * validating, whereas `props` as an array is never valid — the schema
   * declares a record — and nothing passes through it on the way to being
   * right. Same reasoning as `definition/re-exported`.
   */
  if (Array.isArray(authored.props))
    misuse(
      "runtime/props-not-a-map",
      `Node ${authored.id} stores props as a list. "props" is a map of name to value; "params" was the list. Every value in it is being dropped, silently, and the graph would run on its defaults`,
    );

  const bindings: Record<string, PropBinding> = {};
  // A declared default expression, applied only where the document stored
  // nothing at all for the prop. The loop below then runs over what *was*
  // stored, so an authored value or an authored expression overwrites this —
  // which is the whole contract: a default expression is a default, and a file
  // that saved a plain number keeps its number rather than quietly animating.
  const storedProps = authored.props ?? {};
  for (const [name, definition] of Object.entries(
    registration.definition.props ?? {},
  )) {
    if (!definition.expression || name in storedProps) continue;
    bindings[name] = {
      value: props[name],
      expression: definition.expression,
    };
  }
  for (const [name, saved] of Object.entries(storedProps)) {
    const definition = registration.definition.props?.[name];
    if (!definition) continue;
    // `{ value, expression?, channel? }` — the object form declared in
    // contracts/animation.ts. A bare value is the same prop with nothing more
    // to say, which is what every older file on disk contains.
    const object = saved && typeof saved === "object" && "value" in saved
      ? (saved as { value: unknown; expression?: unknown; channel?: unknown })
      : null;
    const stored = object ? object.value : saved;
    const value = runtimeValue(
      // A colour saved as `{ r, g, b }` by the class image nodes reads as one.
      definition.type === "color" ? Color.upgrade(stored) : stored,
      definition.type,
      false,
      `${authored.id}.${name}`,
    );
    props[name] = value;
    // A stored plain value is an author's decision and beats the declared
    // default expression, so any binding seeded above has to go.
    if (!object) {
      delete bindings[name];
      continue;
    }
    const channel = deserializeChannel(object.channel);
    const expression = typeof object.expression === "string" && object.expression
      ? object.expression
      : undefined;
    const binding: PropBinding = {
      value,
      ...(expression ? { expression } : {}),
      ...(isEmptyChannel(channel) ? {} : { channel }),
    };
    // Only a prop that actually carries something, so `animated` stays a real
    // question and an unanimated graph pays nothing for this.
    if (isBoundProp(binding)) bindings[name] = binding;
  }
  return {
    id: authored.id,
    moduleId: registration.moduleId,
    ...(authored.parent ? { parent: authored.parent } : {}),
    registration,
    definition: registration.definition,
    inputs,
    props,
    bindings,
    strayParams: strayParams(authored, registration),
    unknownProps: unknownProps(authored, registration),
    outputs: new Map(),
    bypassed: authored.bypass === true && (registration.moduleId === LOOP_END_MODULE || registration.definition.container === "foreach" ||
      Object.values(registration.definition.outputs ?? {}).some((port) => port.kind === "data" && port.type === "texture")),
  };
}

/**
 * The names a document stored under `params` that this runtime will not read.
 *
 * Nothing above consults `params`: the loops that fill `inputs` and `props`
 * read the definition and then the document's own `inputs` and `props`, so a
 * value left in `params` is dropped without a word and the parameter keeps its
 * default. That is not a hypothetical — on `cascade-logo` it put a seed back to
 * 7 and two rasterizers back to 1024, so three nodes wrote one file and the
 * drawing changed, with every command still reporting success.
 *
 * **Inputs count, not just props.** The first version of this checked props
 * alone and so was blind to exactly the case the conversions produce most: a
 * parameter another node drives has to be declared as an `inputs` entry,
 * because a v1 prop cannot be promoted to a pin. `field-logo`'s `angle` is one,
 * and a negative control over the pre-migration document named five nodes and
 * missed that one.
 *
 * Only names the definition actually declares are reported. A leftover key
 * naming nothing is a different fault, and reporting it would make this fire on
 * documents where no value was lost.
 */
/**
 * Names stored under `props` that the definition does not declare.
 *
 * The mirror of `strayParams`, and the gap that one had: it asks *is anything
 * still under the old key*, which is blind to *did what arrived under the new
 * key arrive in the right form*. One is a leftover, the other is a botched
 * move, and the second is worse because it looks finished.
 *
 * A warning rather than an error, because unlike an array container this is a
 * state a real document reaches honestly: a prop renamed or removed from a
 * definition leaves its value behind, and the graph runs on the defaults. Same
 * class as a leftover under `params`, and the same severity for the same
 * reason — a sketch mid-conversion must keep validating.
 */
export function unknownProps(
  authored: CascadeDocumentNode,
  registration: DefinitionNodeRegistration,
): readonly string[] {
  const props = authored.props;
  if (!props || Array.isArray(props)) return [];
  const declared = registration.definition.props ?? {};
  return Object.keys(props).filter((name) => !(name in declared));
}

export function strayParams(
  authored: CascadeDocumentNode,
  registration: DefinitionNodeRegistration,
): readonly string[] {
  const definition = registration.definition;
  const declared = new Set([
    ...Object.keys(definition.props ?? {}),
    ...Object.keys(definition.inputs ?? {}),
  ]);
  const names = Array.isArray(authored.params)
    ? authored.params.map((saved) => saved?.name)
    : Object.keys(authored.params ?? {});
  return names.filter(
    (name): name is string => typeof name === "string" && declared.has(name),
  );
}

export function specializeCoreRegistration(
  registration: DefinitionNodeRegistration,
  authored: CascadeDocumentNode,
  nodes: readonly CascadeDocumentNode[],
): DefinitionNodeRegistration {
  if (
    registration.moduleId === "cascade.core.Input" ||
    registration.moduleId === "cascade.core.Output"
  ) {
    const type = savedDataType(authored.props?.dataType);
    const inputName = registration.moduleId === "cascade.core.Input" ? "value" : "input";
    return Object.freeze({
      ...registration,
      definition: Object.freeze({
        ...registration.definition,
        inputs: Object.freeze({
          [inputName]: dataInputDefinition(type),
        }),
        outputs: Object.freeze({
          output: { kind: "data", type },
        }),
      }) as NodeDefinition,
    });
  }
  if (registration.moduleId !== "cascade.core.Subnet") return registration;
  const children = nodes.filter((candidate) => candidate.parent === authored.id);
  const inputs = indexedBoundaryPorts(children, "cascade.core.Input", "inputIndex", "input");
  const outputs = indexedBoundaryPorts(children, "cascade.core.Output", "outputIndex", "output");
  return Object.freeze({
    ...registration,
    definition: Object.freeze({
      ...registration.definition,
      ...(Object.keys(inputs).length ? { inputs: Object.freeze(inputs) } : {}),
      ...(Object.keys(outputs).length ? { outputs: Object.freeze(outputs) } : {}),
    }) as NodeDefinition,
  });
}

export function indexedBoundaryPorts(
  nodes: readonly CascadeDocumentNode[],
  moduleId: string,
  propName: string,
  prefix: string,
): Record<string, { readonly kind: "data"; readonly type: CascadeType; readonly default?: null }> {
  const boundaries = nodes
    .filter((node) => (node.module ?? node.type) === moduleId)
    .map((node) => ({
      index: savedIntegerProp(node.props?.[propName]),
      type: savedDataType(node.props?.dataType),
    }))
    .filter((boundary) => boundary.index >= 0);
  const max = boundaries.length ? Math.max(...boundaries.map(({ index }) => index)) : -1;
  const types = new Map(boundaries.map(({ index, type }) => [index, type]));
  return Object.fromEntries(
    Array.from({ length: max + 1 }, (_, index) => [
      `${prefix}_${index}`,
      prefix === "input"
        ? dataInputDefinition(types.get(index) ?? "any")
        : { kind: "data", type: types.get(index) ?? "any" },
    ]),
  );
}

function dataInputDefinition(
  type: CascadeType,
): { readonly kind: "data"; readonly type: CascadeType; readonly default?: null } {
  return type === "any"
    ? { kind: "data", type, default: null }
    : { kind: "data", type };
}

function savedDataType(value: unknown): CascadeType {
  const type = savedStringProp(value);
  return (type || "any") as CascadeType;
}

function savedStringProp(value: unknown): string {
  const unwrapped = value && typeof value === "object" && "value" in value
    ? (value as { value: unknown }).value
    : value;
  return typeof unwrapped === "string" ? unwrapped : "";
}

function savedIntegerProp(value: unknown): number {
  const unwrapped = value && typeof value === "object" && "value" in value
    ? (value as { value: unknown }).value
    : value;
  return typeof unwrapped === "number" && Number.isInteger(unwrapped)
    ? unwrapped
    : 0;
}

export function graphBoundaries(
  nodes: readonly RuntimeNode[],
  moduleId: "cascade.core.Input" | "cascade.core.Output",
  nameProp: "inputName" | "outputName",
): ReadonlyMap<string, RuntimeNode> {
  const boundaries = new Map<string, RuntimeNode>();
  for (const node of nodes) {
    if (node.parent || node.moduleId !== moduleId) continue;
    const name = savedStringProp(node.props[nameProp]).trim() || node.id;
    if (boundaries.has(name))
      misuse("runtime/duplicate-graph-boundary", `Duplicate graph boundary name ${name}`);
    boundaries.set(name, node);
  }
  return boundaries;
}

export function boundaryInspection(
  boundaries: ReadonlyMap<string, RuntimeNode>,
  portName: string,
): Readonly<Record<string, Readonly<{ nodeId: string; type: string }>>> {
  return Object.freeze(Object.fromEntries(
    [...boundaries].map(([name, node]) => [
      name,
      Object.freeze({
        nodeId: node.id,
        type: node.definition.outputs?.[portName]?.kind === "data"
          ? node.definition.outputs[portName].type
          : "any",
      }),
    ]),
  ));
}

export function isStructuralProp(node: RuntimeNode, name: string): boolean {
  if (node.moduleId === "cascade.core.Input")
    return name === "inputIndex" || name === "inputName" || name === "dataType";
  if (node.moduleId === "cascade.core.Output")
    return name === "outputIndex" || name === "outputName" || name === "dataType";
  return false;
}

export function materializeConnection(
  connection: CascadeDocumentConnection,
  index: number,
  nodes: ReadonlyMap<string, RuntimeNode>,
): RuntimeConnection {
  const endpoints: {
    source: { nodeId: string; outputName: string };
    target: { nodeId: string; inputName: string };
  } = Array.isArray(connection)
    ? {
        source: {
          nodeId: connection[0][0],
          outputName:
            connection[0][2] ??
            outputName(nodes.get(connection[0][0]), connection[0][1]),
        },
        target: {
          nodeId: connection[1][0],
          inputName:
            connection[1][2] ??
            inputName(nodes.get(connection[1][0]), connection[1][1]),
        },
      }
    : {
        source: {
          nodeId: (connection as Exclude<CascadeDocumentConnection, readonly unknown[]>).source.nodeId,
          outputName: (connection as Exclude<CascadeDocumentConnection, readonly unknown[]>).source.outputName,
        },
        target: {
          nodeId: (connection as Exclude<CascadeDocumentConnection, readonly unknown[]>).target.nodeId,
          inputName: (connection as Exclude<CascadeDocumentConnection, readonly unknown[]>).target.inputName,
        },
      };
  const source = nodes.get(endpoints.source.nodeId);
  const target = nodes.get(endpoints.target.nodeId);
  if (!source || !target)
    misuse(
      "runtime/invalid-connection",
      `Connection ${index} references an unknown node`,
    );
  const output = source.definition.outputs?.[endpoints.source.outputName];
  let input = target.definition.inputs?.[endpoints.target.inputName];
  let variadicIndex: number | undefined;
  if (!input && /^input_\d+$/.test(endpoints.target.inputName)) {
    const variadic = variadicInputName(target);
    if (variadic !== undefined) {
      variadicIndex = Number(endpoints.target.inputName.slice("input_".length));
      endpoints.target.inputName = variadic;
      input = target.definition.inputs?.[variadic];
    }
  }
  if (!output || !input)
    misuse(
      "runtime/invalid-connection",
      `Connection ${index} references an unknown port`,
    );
  if (output.kind !== input.kind)
    misuse(
      "runtime/connection-kind",
      `Connection ${index} mixes ${output.kind} and ${input.kind}`,
    );
  if (
    output.kind === "data" &&
    input.kind === "data" &&
    !canConnectTypes(output.type, input.type, input.alsoAccepts)
  )
    misuse(
      "runtime/connection-type",
      `Connection ${index} has incompatible types ${output.type} and ${input.type}`,
    );
  if (
    output.kind === "data" &&
    input.kind === "data" &&
    output.type === "bundle" &&
    input.type === "bundle" &&
    !bundleSchemasCompatible(output.schema, input.schema)
  )
    misuse(
      "runtime/connection-schema",
      `Connection ${index} wires a ${output.schema} bundle into an input that takes ${input.schema}`,
    );
  return Object.freeze({
    source: Object.freeze(endpoints.source),
    target: Object.freeze(endpoints.target),
    kind: output.kind,
    order: index,
    ...(variadicIndex === undefined ? {} : { variadicIndex }),
  });
}

export function validateCardinality(
  nodes: ReadonlyMap<string, RuntimeNode>,
  connections: readonly RuntimeConnection[],
): void {
  const counts = new Map<string, number>();
  for (const connection of connections) {
    if (connection.kind !== "data") continue;
    const key = `${connection.target.nodeId}\0${connection.target.inputName}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    const input = nodes.get(connection.target.nodeId)?.definition.inputs?.[
      connection.target.inputName
    ];
    if (count > 1 && input?.kind === "data" && !input.variadic)
      misuse(
        "runtime/input-cardinality",
        `${connection.target.nodeId}.${connection.target.inputName} accepts one connection`,
      );
  }
}

export function validateHierarchy(
  nodes: readonly RuntimeNode[],
  byId: ReadonlyMap<string, RuntimeNode>,
): void {
  for (const node of nodes) {
    if (!node.parent) continue;
    const parent = byId.get(node.parent);
    if (!parent)
      misuse(
        "runtime/parent-not-found",
        `Node ${node.id} references missing parent ${node.parent}`,
      );
    if (
      parent.definition.container !== "subnet" &&
      parent.definition.container !== "feedback" &&
      parent.definition.container !== "foreach"
    )
      misuse(
        "runtime/parent-not-container",
        `Node ${node.id} parent ${node.parent} is not a container`,
      );
  }
  for (const node of nodes) {
    const visited = new Set<string>([node.id]);
    let parentId = node.parent;
    while (parentId) {
      if (visited.has(parentId))
        misuse(
          "runtime/parent-cycle",
          `Node hierarchy contains a cycle through ${parentId}`,
        );
      visited.add(parentId);
      parentId = byId.get(parentId)?.parent;
    }
  }
}

/** Whether `node` sits inside the container `ownerId`, at any depth. */
function isInside(node: RuntimeNode, ownerId: string, byId: ReadonlyMap<string, RuntimeNode>): boolean {
  for (let parentId = node.parent; parentId; parentId = byId.get(parentId)?.parent)
    if (parentId === ownerId) return true;
  return false;
}

/**
 * A For Each box's pieces cannot be read from outside, and cannot be triggered
 * from it. Both would show the last piece to something that cooks after the
 * merge, so the graph is refused at load rather than quietly giving that.
 *
 * Wires into the box are fine: they cook once, outside, and the contents read
 * them every piece. Only the box's own merged result leaves it.
 */
export function validateForEachWires(
  nodes: readonly RuntimeNode[],
  byId: ReadonlyMap<string, RuntimeNode>,
  connections: readonly RuntimeConnection[],
): void {
  const boxes = nodes.filter((node) => node.definition.container === "foreach");
  if (boxes.length === 0) return;
  for (const connection of connections) {
    const source = byId.get(connection.source.nodeId);
    const target = byId.get(connection.target.nodeId);
    if (!source || !target) continue;
    for (const box of boxes) {
      if (isInside(source, box.id, byId) && !isInside(target, box.id, byId))
        misuse(
          "runtime/foreach-wire-out",
          `${source.id}.${connection.source.outputName} is read outside the For Each box ${box.id}, which would see only the last piece. Wire it into the box's own output instead.`,
        );
    }
    const touchesBox = (node: RuntimeNode) =>
      node.definition.container === "foreach" || boxes.some((box) => isInside(node, box.id, byId));
    if (connection.kind === "trigger" && (touchesBox(source) || touchesBox(target)))
      misuse(
        "runtime/foreach-trigger",
        `Trigger ${source.id} to ${target.id} is inside or into a For Each box. Pieces cook without triggers; remove the wire.`,
      );
  }
}

export function snapshotRegistration(
  registration: NodeRegistration,
): NodeRegistration {
  if (registration.kind === "legacy-dynamic")
    return Object.freeze({ ...registration });
  const definition = snapshot(registration.definition) as NodeDefinition;
  return Object.freeze({ ...registration, definition });
}

