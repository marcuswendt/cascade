/**
 * What a loaded .cascade file said, kept so that a save says it again.
 *
 * The live graph understands only part of a file, and some of it only once a
 * module has run. So a save compares what the live graph would write now with
 * what it would have written straight after the load: where nothing changed the
 * file's own words go back, unknown fields included, and where something did
 * the live value is written.
 */
import { deserializeChannel, serializeChannel } from '../../packages/runtime/src/animation/channel.js';
import { isColorValue, normalizeColor } from '../utils/colorUtils.js';
import type { Node } from './Node.js';

type Json = Record<string, any>;

interface Kept {
  readonly file: Json;
  /** The live value of each of the file's fields straight after the load, as JSON. */
  readonly loaded: Json;
}

const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Whether a live value is still the file's. Studio holds a colour as `{ r, g, b }`, however the file wrote it. */
function sameValue(file: any, live: any): boolean {
  if (sameJson(file, live)) return true;
  if (!isRecord(live) || !isColorValue(live) || !isColorValue(file)) return false;
  const [left, right] = [normalizeColor(file), normalizeColor(live as any)];
  return left.r === right.r && left.g === right.g && left.b === right.b && (left.a ?? 1) === (right.a ?? 1);
}

const keep = (file: Json, live: Json): Kept => ({
  file: { ...file },
  loaded: Object.fromEntries(Object.keys(file).map(key => [key, JSON.stringify(live[key])])),
});

/** The file's fields in the file's order, then what the live graph adds. `own` fields are already decided. */
function write(kept: Kept, live: Json, own: Json): Json {
  const now: Json = { ...live, ...own };
  const result: Json = {};
  for (const key of new Set([...Object.keys(kept.file), ...Object.keys(now)])) {
    const untouched = !(key in own) && key in kept.file && JSON.stringify(live[key]) === kept.loaded[key];
    const value = untouched ? kept.file[key] : now[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/** The file's list, then the live entries it does not have. */
function union(file: unknown, live: Json[] | undefined, key: string): unknown {
  if (!Array.isArray(file)) return file ?? live;
  return [...file, ...(live ?? []).filter(entry => !file.some(each => each?.[key] === entry[key]))];
}

function paramsAndProps(node: Node, file: Json, live: Json): Json {
  const fileProps: Json = isRecord(file.props) ? file.props : {};
  const liveProps: Json = { ...live.props };
  const liveParams = new Map<string, Json>((live.params ?? []).map((entry: Json) => [entry.name, entry]));

  let params: unknown = live.params;
  if (Array.isArray(file.params)) {
    const written: unknown[] = [];
    for (const entry of file.params) {
      const name = entry?.name;
      if (!name) written.push(entry);
      const parameter = node.parameters.find(each => each.name === name);
      if (!name || !parameter) continue;
      // A definition's setting is public under props: a plain param moves there, with its value.
      if (parameter.documentField === 'props' && name in liveProps && !(name in fileProps)
        && Object.keys(entry).every(key => key === 'name' || key === 'value')) continue;
      // A prop of the same name wins on load, so the param beside it says nothing about the live value.
      if (Boolean(entry.promoted) === Boolean(parameter.promoted)
        && (name in fileProps || sameValue(entry.value, node.rawParameterValue(name)))) {
        written.push(entry);
        const prop = node.props[name];
        if (!prop?.expression && !prop?.channel?.keys?.length) delete liveProps[name];
      } else {
        // Edited: the new value in the entry, beside what else the file said there.
        const { promoted: _, ...said } = entry;
        const noted = Object.keys(said).some(key => key !== 'name' && key !== 'value');
        if (liveParams.has(name)) written.push({ ...said, ...liveParams.get(name) });
        else if (noted) {
          written.push({ ...said, value: node.rawParameterValue(name) });
          if (!node.props[name]?.expression && !node.props[name]?.channel?.keys?.length) delete liveProps[name];
        }
      }
      liveParams.delete(name);
    }
    written.push(...liveParams.values());
    params = written.length || !file.params.length ? written : undefined;
  } else if (isRecord(file.params)) {
    // Studio never reads a record of params: it stays, as a list once there is something to add to it.
    params = !live.params ? file.params : [
      ...Object.entries(file.params).filter(([name]) => !liveParams.has(name)).map(([name, value]) => ({ name, value })),
      ...live.params,
    ];
  }

  const props: Json = {};
  for (const [name, entry] of Object.entries(fileProps)) {
    const prop = node.props[name];
    if (!prop && !node.parameters.some(parameter => parameter.name === name)) continue;
    const said: Json = isRecord(entry) && 'value' in entry ? entry : { value: entry };
    const untouched = sameValue(said.value, node.rawParameterValue(name))
      && (said.expression || undefined) === (prop?.expression || undefined)
      && sameJson(said.channel ? serializeChannel(deserializeChannel(said.channel)) : undefined, serializeChannel(prop?.channel));
    if (untouched) { props[name] = entry; continue; }
    const now = live.props?.[name] ?? node.serializePropValue(name, node.rawParameterValue(name));
    const { value: _value, expression: _expression, channel: _channel, ...noted } = said;
    const wrapped = prop?.expression || prop?.channel?.keys?.length;
    props[name] = Object.keys(noted).length ? { ...noted, ...(wrapped ? now : { value: now }) } : now;
  }
  const all = { ...props, ...liveProps, ...props };
  return { params, props: Object.keys(all).length || (file.props && !Object.keys(fileProps).length) ? all : undefined };
}

function inputs(node: Node, file: Json, live: Json): unknown {
  const said = file.inputs;
  if (!said || typeof said !== 'object') return live.inputs ?? said;

  /** The value to write; `gone` when the pin became a parameter again. */
  const read = (name: string, value: unknown): { value: unknown; gone?: boolean } => {
    const port = node.inputs.find(each => each.name === name);
    if (!port) return { value, gone: node.parameters.some(each => each.name === name && !each.promoted) };
    if (port.connections?.length || typeof port.value === 'function') return { value };
    // A file that gives no value means the module's default.
    const untouched = sameValue(value ?? null, port.value ?? null) || (value == null && sameJson(port.defaultValue, port.value));
    return { value: untouched ? value : port.value ?? null };
  };
  const added = (names: unknown[]): Json[] => (live.inputs ?? []).filter((entry: Json) => !names.includes(entry.name));

  if (Array.isArray(said)) {
    const kept = said.flatMap(entry => {
      if (!entry?.name) return [entry];
      const field = 'defaultValue' in entry || !('value' in entry) ? 'defaultValue' : 'value';
      const now = read(entry.name, entry[field]);
      if (now.gone) return [];
      return [now.value === entry[field] ? entry : { ...entry, [field]: now.value }];
    });
    const all = [...kept, ...added(said.map(entry => entry?.name))];
    return all.length || !said.length ? all : undefined;
  }
  return Object.fromEntries([
    ...Object.entries(said).map(([name, value]) => ({ name, ...read(name, value) })).filter(now => !now.gone).map(now => [now.name, now.value]),
    ...added(Object.keys(said)).map(entry => [entry.name, entry.defaultValue]),
  ]);
}

export class LoadedFile {
  private readonly elements = new WeakMap<Node, Kept>();
  private readonly top: Kept;
  private readonly metadata: Kept;
  private readonly project: Kept;

  /** `live` is what the graph would write straight after the load; `skipped` are the nodes it could not make. */
  constructor(file: Json, live: Json, private readonly skipped: readonly Json[]) {
    this.top = keep(file, { ...live, nodes: undefined, annotations: undefined, connections: undefined });
    this.metadata = keep(isRecord(file.metadata) ? file.metadata : {}, live.metadata);
    this.project = keep(isRecord(file.project) ? file.project : {}, live.project ?? {});
  }

  keepElement(element: Node, file: Json, live: Json): void {
    this.elements.set(element, keep(file, live));
  }

  writeAnnotation(annotation: Node, live: Json): Json {
    const kept = this.elements.get(annotation);
    // A line's open mark is the default, which is never written.
    const open = live.type === 'Line' && kept?.file.mark === 'open';
    return kept ? write(kept, live, { id: live.id, ...(open ? { mark: live.mark } : {}) }) : live;
  }

  writeNode(node: Node, live: Json): Json {
    const kept = this.elements.get(node);
    if (!kept) return live;
    return write(kept, live, { id: live.id, ...paramsAndProps(node, kept.file, live), inputs: inputs(node, kept.file, live) });
  }

  /** The node runs another module now: what the file said about the old one is over. */
  retarget(node: Node, reconciled: boolean): void {
    const kept = this.elements.get(node);
    if (!kept) return;
    const over = ['module', 'type', 'source', 'file', 'code', 'state', ...(reconciled ? ['props', 'params', 'inputs', 'outputs'] : [])];
    this.elements.set(node, { ...kept, file: Object.fromEntries(Object.entries(kept.file).filter(([key]) => !over.includes(key))) });
  }

  writeDocument(live: Json): Json {
    const { file } = this.top;
    const emptyList = (key: string) => live[key] ?? (Array.isArray(file[key]) && !file[key].length ? [] : undefined);
    return write(this.top, live, {
      version: live.version,
      metadata: write(this.metadata, live.metadata, { modified: live.metadata.modified }),
      ...(isRecord(file.project) ? { project: write(this.project, live.project ?? {}, {}) } : {}),
      packages: union(file.packages, live.packages, 'name'),
      assets: isRecord(file.assets) ? { ...file.assets, manifest: union(file.assets.manifest, live.assets?.manifest, 'id') } : file.assets ?? live.assets,
      annotations: emptyList('annotations'),
      nodes: [...live.nodes, ...this.skipped],
      connections: emptyList('connections'),
    });
  }
}

/** Where one end of a file's wire goes, in the array form or the object form. */
export function wireEnd(wire: any, side: 'from' | 'to'): { nodeId?: unknown; index?: unknown; name?: unknown } {
  if (Array.isArray(wire)) {
    const end = wire[side === 'from' ? 0 : 1];
    return Array.isArray(end) ? { nodeId: end[0], index: end[1], name: end[2] } : {};
  }
  return side === 'from'
    ? { nodeId: wire?.source?.nodeId, name: wire?.source?.outputName }
    : { nodeId: wire?.target?.nodeId, name: wire?.target?.inputName };
}

export function renameWireNode(wire: any, oldId: string, newId: string): void {
  for (const end of Array.isArray(wire) ? wire : [wire?.source, wire?.target]) {
    if (Array.isArray(end)) { if (end[0] === oldId) end[0] = newId; }
    else if (end?.nodeId === oldId) end.nodeId = newId;
  }
}
