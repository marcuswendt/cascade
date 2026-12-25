/**
 * Node aliases: a renamed or folded node keeps old graphs working.
 *
 * Two sources feed one table (old module id -> keeper plus a map): a keeper
 * definition's `replaces`, and a project's cascade.json `aliases`. A graph is
 * never rewritten here; `applyAliases` returns a resolved copy for load, check
 * and cook, and `cascade check --fix` is the one thing that writes the result
 * back. Pure data in and out, so the CLI, the server and Studio share it.
 */
import { isRetiredType, RETIRED_TYPES, type NodeAlias, type NodeDefinition } from "@cascade/contracts";

const DEPRECATED_ALIAS = "node/deprecated-alias";
const DEPRECATED_PROP_ALIAS = "node/deprecated-prop-alias";
const DEPRECATED_TYPE = "node/deprecated-type";

/** Spellings a prop name also accepts, core-wide: the convention name is the key. */
export const CONVENTION_PROP_ALIASES: Readonly<Record<string, readonly string[]>> = {
  dpi: ["ppi"],
  enabled: ["go", "approve"],
};

export interface ResolvedAlias extends NodeAlias {
  readonly module: string;
}
export type AliasTable = ReadonlyMap<string, ResolvedAlias>;

interface GraphNode {
  id?: string;
  module?: string;
  type?: string;
  props?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The table a set of definitions contributes: every `replaces` entry points at its owner. */
export function aliasTable(
  definitions: Iterable<{ moduleId: string; definition: Pick<NodeDefinition, "replaces"> }>,
  project?: unknown,
): Map<string, ResolvedAlias> {
  const table = new Map<string, ResolvedAlias>();
  for (const { moduleId, definition } of definitions)
    for (const entry of definition.replaces ?? [])
      table.set(entry.module, { module: moduleId, props: entry.props, ports: entry.ports, set: entry.set });
  // The project's own map wins over a definition's: it is the more local statement.
  if (project && typeof project === "object")
    for (const [old, value] of Object.entries(project as Record<string, unknown>)) {
      const entry = value as NodeAlias | null;
      if (entry && typeof entry === "object" && typeof entry.module === "string" && entry.module)
        table.set(old, { module: entry.module, props: entry.props, ports: entry.ports, set: entry.set });
    }
  return table;
}

const moduleOf = (node: GraphNode): string =>
  typeof node.module === "string" ? node.module : typeof node.type === "string" ? node.type : "";

/** Follow old -> keeper (-> keeper...), composing prop maps and `set`; null when `id` is not an alias. */
function resolveAlias(id: string, table: AliasTable): ResolvedAlias | null {
  let current = table.get(id);
  if (!current) return null;
  let module = current.module;
  let props: Record<string, string> = { ...current.props };
  let set: Record<string, unknown> = { ...current.set };
  let ports: Record<string, string> = { ...current.ports };
  for (let hops = 0; hops < 8; hops++) {
    const next = table.get(module);
    if (!next || next.module === id) break;
    props = { ...Object.fromEntries(Object.entries(props).map(([from, to]) => [from, next.props?.[to] ?? to])), ...next.props };
    ports = { ...Object.fromEntries(Object.entries(ports).map(([from, to]) => [from, next.ports?.[to] ?? to])), ...next.ports };
    set = { ...Object.fromEntries(Object.entries(set).map(([key, value]) => [next.props?.[key] ?? key, value])), ...next.set };
    module = next.module;
  }
  current = { module, props, ports, set };
  return current;
}

export interface AliasResult {
  readonly document: any;
  readonly warnings: string[];
  /** Old id -> keeper id for every alias the document used. */
  readonly replaced: ReadonlyMap<string, string>;
}

/**
 * Resolve aliased module ids in a graph document (a copy; the input is not
 * touched). `exists` says which ids are real modules: a real module is never
 * treated as an alias, so the old file keeps winning until it is removed.
 */
export function applyAliases(document: any, table: AliasTable, exists: (id: string) => boolean = () => false): AliasResult {
  const replaced = new Map<string, string>();
  const warnings: string[] = [];
  if (!document || !Array.isArray(document.nodes) || table.size === 0) return { document, warnings, replaced };
  let changed = false;
  const portMaps = new Map<string, Record<string, string>>();
  const nodes = document.nodes.map((node: GraphNode) => {
    const id = node ? moduleOf(node) : "";
    if (!id || exists(id)) return node;
    const alias = resolveAlias(id, table);
    if (!alias) return node;
    changed = true;
    if (alias.ports && Object.keys(alias.ports).length && typeof node.id === "string") portMaps.set(node.id, alias.ports as Record<string, string>);
    if (!replaced.has(id)) {
      replaced.set(id, alias.module);
      warnings.push(`${DEPRECATED_ALIAS}: ${id} is now ${alias.module}; the graph still loads, rename it (cascade check --fix rewrites the file)`);
    }
    const next: GraphNode = { ...node };
    if (typeof node.module === "string") next.module = alias.module;
    else next.type = alias.module;
    const props: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(node.props ?? {})) props[alias.props?.[name] ?? name] = value;
    for (const [name, value] of Object.entries(alias.set ?? {})) if (!(name in props)) props[name] = value;
    if (node.props || Object.keys(props).length) next.props = props;
    return next;
  });
  if (!changed) return { document, warnings, replaced };
  const next = { ...document, nodes };
  if (portMaps.size && Array.isArray(document.connections)) next.connections = document.connections.map((connection: any) => rewirePorts(connection, portMaps));
  return { document: next, warnings, replaced };
}

/** One connection with the ports of aliased nodes renamed (tuple or object form). */
function rewirePorts(connection: any, maps: ReadonlyMap<string, Record<string, string>>): any {
  const rename = (nodeId: unknown, port: unknown): unknown =>
    typeof nodeId === "string" && typeof port === "string" ? (maps.get(nodeId)?.[port] ?? port) : port;
  if (Array.isArray(connection)) {
    return connection.map((end: unknown) => {
      if (!Array.isArray(end) || typeof end[2] !== "string") return end;
      const port = rename(end[0], end[2]);
      return port === end[2] ? end : [end[0], end[1], port];
    });
  }
  if (connection?.source && connection?.target) {
    return {
      ...connection,
      source: { ...connection.source, outputName: rename(connection.source.nodeId, connection.source.outputName) },
      target: { ...connection.target, inputName: rename(connection.target.nodeId, connection.target.inputName) },
    };
  }
  return connection;
}

/**
 * `ppi` for `dpi`, `go`/`approve` for `enabled`: only where the node's
 * definition declares the convention name and not the old one. `definitionFor`
 * is asked once per module id.
 */
export function applyPropConventions(
  document: any,
  definitionFor: (moduleId: string) => Pick<NodeDefinition, "props"> | undefined,
): AliasResult {
  const warnings: string[] = [];
  const replaced = new Map<string, string>();
  if (!document || !Array.isArray(document.nodes)) return { document, warnings, replaced };
  const old = new Set(Object.values(CONVENTION_PROP_ALIASES).flat());
  const cache = new Map<string, Pick<NodeDefinition, "props"> | undefined>();
  let changed = false;
  const nodes = document.nodes.map((node: GraphNode) => {
    if (!node?.props || !Object.keys(node.props).some((name) => old.has(name))) return node;
    const id = moduleOf(node);
    if (!cache.has(id)) cache.set(id, definitionFor(id));
    const declared = cache.get(id)?.props;
    if (!declared) return node;
    let props: Record<string, unknown> | undefined;
    for (const [convention, spellings] of Object.entries(CONVENTION_PROP_ALIASES)) {
      if (!(convention in declared)) continue;
      for (const spelling of spellings) {
        if (spelling in declared || !(spelling in node.props)) continue;
        props ??= { ...node.props };
        if (!(convention in props)) props[convention] = props[spelling];
        delete props[spelling];
        const key = `${id}.${spelling}`;
        if (!replaced.has(key)) {
          replaced.set(key, convention);
          warnings.push(`${DEPRECATED_PROP_ALIAS}: ${id} prop "${spelling}" is spelled "${convention}"; the old spelling still works`);
        }
      }
    }
    if (!props) return node;
    changed = true;
    return { ...node, props };
  });
  return { document: changed ? { ...document, nodes } : document, warnings, replaced };
}

/**
 * One warning per place a retired type is still declared: a project node's
 * ports and props, and a subnet Input or Output's saved `dataType`. Nothing is
 * rewritten; the type keeps connecting and passing values as it did.
 */
export function retiredTypeWarnings(
  document: { readonly nodes?: readonly GraphNode[] },
  definitions: Iterable<{ moduleId: string; definition: Pick<NodeDefinition, "inputs" | "outputs" | "props"> }>,
): string[] {
  const warnings: string[] = [];
  const check = (where: string, type: unknown): void => {
    if (typeof type === "string" && isRetiredType(type))
      warnings.push(`${DEPRECATED_TYPE}: ${where} is declared "${type}", which is retired; it still loads and passes values through, declare "${RETIRED_TYPES[type]}" instead`);
  };
  for (const { moduleId, definition } of definitions)
    for (const [kind, ports] of [["input", definition.inputs], ["output", definition.outputs], ["prop", definition.props]] as const)
      for (const [name, port] of Object.entries(ports ?? {})) check(`${moduleId} ${kind} "${name}"`, (port as { type?: unknown }).type);
  for (const node of document.nodes ?? []) {
    if (!/^(cascade\.core\.)?(Input|Output)$/.test(moduleOf(node))) continue;
    const saved = node.props?.dataType;
    check(`${moduleOf(node)} "${node.id}"`, saved && typeof saved === "object" ? (saved as { value?: unknown }).value : saved);
  }
  return warnings;
}
