import { CORE_TYPES, isRetiredType, suggestName, unknownFieldMessage } from "@cascade/contracts";
import type { Diagnostic, NodeCapabilityName } from "@cascade/contracts";
import { parseBundleFieldPath, remoteBundlePath } from "./expressions/bundlePaths.js";
import type { RuntimeConnection, RuntimeNode } from "./runtimeTypes.js";
import { expressionPaths } from "./runtimeTopology.js";
import type { RuntimeCapabilities, RuntimeHost } from "./types.js";

/** What preflight reads from the graph it checks. */
export interface PreflightContext {
  readonly host: RuntimeHost;
  readonly byId: ReadonlyMap<string, RuntimeNode>;
  readonly dataConnectionsByInput: ReadonlyMap<string, readonly RuntimeConnection[]>;
}

/** A node the browser host runs through the server bridge. */
export function isRemote(host: RuntimeHost, node: RuntimeNode): boolean {
  return (
    host.environment === "browser" &&
    node.definition.runsOn === "server" &&
    !!host.capabilities.serverBridge
  );
}

/** What the host gives this node: its own set when the host has one for it, else the shared one. */
export function capabilitiesFor(host: RuntimeHost, node: RuntimeNode): RuntimeCapabilities {
  return host.nodeCapabilities?.({ id: node.id, moduleId: node.moduleId }) ?? host.capabilities;
}

/**
 * Every reason this host cannot run these nodes, collected rather than
 * thrown. `assertPreflight` is the run path and raises the first of them;
 * `preflight()` is the static path and hands the whole list to a caller that
 * is not executing anything.
 *
 * There is deliberately one implementation. `validate` and `check` used to
 * answer "will this graph run?" without ever consulting a host, so a node
 * declaring a capability nobody installs passed both and then failed here —
 * the two commands could not see the fault they exist to report. Any second
 * copy of these rules would drift back into that.
 */
export function preflightDiagnostics(
  ctx: PreflightContext,
  nodes: readonly RuntimeNode[],
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const push = (code: string, nodeId: string, message: string) =>
    diagnostics.push({ phase: "preflight", code, path: nodeId, message });
  const unchecked = new Set<string>();
  for (const node of nodes) {
    for (const [name, port] of Object.entries({ ...node.definition.inputs, ...node.definition.outputs, ...node.definition.props })) {
      const type = "type" in port ? port.type : "any";
      if (unchecked.has(type) || isRetiredType(type) || (CORE_TYPES as readonly string[]).includes(type)) continue;
      unchecked.add(type);
      push("runtime/unchecked-type", node.id, `${name} has the type ${type}, which Cascade does not know: a wrong value of it is not caught`);
    }
    if (node.unknownProps.length)
      push(
        "runtime/unknown-props",
        node.id,
        `${node.moduleId} stores ${node.unknownProps.join(", ")} under "props", and its definition declares no such prop — ${node.unknownProps.length === 1 ? "that value was" : "those values were"} dropped on load. A prop renamed or removed leaves its value behind; a name that never existed is a typo`,
      );
    if (node.strayParams.length)
      push(
        "runtime/stray-params",
        node.id,
        `${node.moduleId} stores ${node.strayParams.join(", ")} under "params", which this runtime does not read — move ${node.strayParams.length === 1 ? "it" : "them"} to "props" or "inputs", whichever the definition declares, or the ${node.strayParams.length === 1 ? "value is" : "values are"} silently the default`,
      );
    const remote = isRemote(ctx.host, node);
    const locationWorks =
      node.definition.runsOn === "portable" ||
      node.definition.runsOn === ctx.host.environment ||
      remote;
    if (!locationWorks) {
      push(
        "runtime/preflight-environment",
        node.id,
        `${node.moduleId} requires ${node.definition.runsOn}`,
      );
      continue;
    }
    if (remote) {
      const hasTriggers = [
        ...Object.values(node.definition.inputs ?? {}),
        ...Object.values(node.definition.outputs ?? {}),
      ].some((port) => port.kind === "trigger");
      if (hasTriggers)
        push(
          "runtime/preflight-bridge-trigger",
          node.id,
          `${node.moduleId} cannot send triggers over the server bridge`,
        );
      const hasTexture = [
        ...Object.values(node.definition.inputs ?? {}),
        ...Object.values(node.definition.outputs ?? {}),
      ].some((port) => port.kind === "data" && port.type === "texture");
      if (hasTexture)
        push(
          "runtime/preflight-bridge-texture",
          node.id,
          `${node.moduleId} cannot send textures over the server bridge`,
        );
    } else if (node.definition.capabilities?.length) {
      const capabilities = capabilitiesFor(ctx.host, node);
      for (const capability of node.definition.capabilities)
        if (!capabilities[capability as NodeCapabilityName])
          push(
            "runtime/missing-capability",
            node.id,
            `Missing capability ${capability} for ${node.moduleId} (node ${node.id}) — the ${ctx.host.environment} host ${provides(capabilities)}`,
          );
    }
  }
  diagnostics.push(...bundleDiagnostics(ctx, nodes));
  return diagnostics;
}
/**
 * Bundle fields read by name, checked against what the producer declares:
 * a consumer's declared `fields`, an expression's `ch("format.dpi")`, and a
 * Pick's `field`. A producer that declares no fields (Pack, a subnet Input,
 * a project node that left them out) cannot be checked and is not. Reading
 * another node's bundle by absolute path is refused with what to do instead.
 */
function bundleDiagnostics(ctx: PreflightContext, nodes: readonly RuntimeNode[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const push = (nodeId: string, code: string, message: string, at = nodeId) =>
    diagnostics.push({ phase: "preflight", code, path: at, message });
  const producerFields = (node: RuntimeNode, input: string): string[] | null => {
    const connection = ctx.dataConnectionsByInput.get(`${node.id}\0${input}`)?.[0];
    if (!connection) return null;
    const output = ctx.byId.get(connection.source.nodeId)?.definition.outputs?.[
      connection.source.outputName
    ];
    if (output?.kind !== "data" || output.type !== "bundle" || !output.fields) return null;
    return Object.keys(output.fields);
  };
  for (const node of nodes) {
    for (const [name, input] of Object.entries(node.definition.inputs ?? {})) {
      if (input.kind !== "data" || input.type !== "bundle" || !input.fields) continue;
      const known = producerFields(node, name);
      if (!known) continue;
      for (const field of input.fields)
        if (!known.includes(field))
          push(node.id, "runtime/bundle-unknown-field",
            unknownFieldMessage(field, known, `${node.id}.${name} (declared fields)`),
            `${node.id}.${name}`);
    }
    if (node.moduleId === "cascade.core.Pick") {
      const field = String(node.props.field ?? "").trim();
      const known = producerFields(node, "bundle");
      if (field && known && !known.includes(field))
        push(node.id, "runtime/bundle-unknown-field",
          unknownFieldMessage(field, known, `${node.id}.field`), `${node.id}.field`);
    }
    for (const [prop, binding] of Object.entries(node.bindings)) {
      if (!binding.expression) continue;
      for (const path of expressionPaths(binding.expression)) {
        const remote = remoteBundlePath(path);
        if (remote) {
          const owner = ctx.byId.get(remote.node);
          const output = owner?.definition.outputs?.[remote.port];
          if (output?.kind === "data" && output.type === "bundle")
            push(node.id, "runtime/bundle-remote-read",
              `${node.id}.${prop} reads "${path}", another node's bundle, without a wire. `
              + `Wire ${remote.node}.${remote.port} into a bundle input on ${node.id} and read "${remote.port}.${remote.field}" instead`,
              `${node.id}.${prop}`);
          continue;
        }
        const reference = parseBundleFieldPath(path);
        if (!reference) continue;
        const input = node.definition.inputs?.[reference.port];
        if (!input) {
          const ports = Object.entries(node.definition.inputs ?? {})
            .filter(([, item]) => item.kind === "data" && item.type === "bundle")
            .map(([portName]) => portName);
          const suggestion = suggestName(reference.port, ports);
          push(node.id, "runtime/bundle-unknown-port",
            `${node.id}.${prop} reads "${path}", but ${node.moduleId} has no input "${reference.port}"`
            + (suggestion ? ` — did you mean "${suggestion}.${reference.field}"?` : ""),
            `${node.id}.${prop}`);
          continue;
        }
        if (input.kind !== "data" || input.type !== "bundle") continue;
        const known = producerFields(node, reference.port);
        if (known && !known.includes(reference.field))
          push(node.id, "runtime/bundle-unknown-field",
            unknownFieldMessage(reference.field, known, `${node.id}.${prop}`),
            `${node.id}.${prop}`);
      }
    }
  }
  return diagnostics;
}
/**
 * What the host actually installed, asked of the host rather than written
 * down. `serverBridge` is left out: it is how a node runs somewhere else,
 * not a capability a definition can declare.
 */
function provides(capabilities: RuntimeCapabilities): string {
  const supplied = (
    Object.keys(capabilities) as (keyof RuntimeCapabilities)[]
  )
    .filter((name) => name !== "serverBridge" && !!capabilities[name])
    .sort();
  return supplied.length
    ? `provides ${supplied.join(", ")}`
    : `provides no capabilities`;
}
