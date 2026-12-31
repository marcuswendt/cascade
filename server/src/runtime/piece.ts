/**
 * `cascade/piece`: the running half of `cascade piece piece.ts`.
 *
 * A piece file exports plain `settings` and a `draw` function. This turns the
 * settings into node props (type from the value, group from the nesting), turns
 * a node's props back into the shape that was written, and calls `draw` with a
 * canvas and a few helpers. The command (src/cli/piece.ts) generates the node
 * that calls `drawPiece`; both use `settingFields`, so they cannot disagree.
 */
import { readBytes, readImage, surface, writeImage, type ImageNodeContext, type ImageRef } from './image.js';
import { readTexture, renderTarget } from './gpu.js';

export interface SettingField {
  /** The node prop: `form.lineWidth` is `formLineWidth`. */
  readonly prop: string;
  /** Where it was written: `form.lineWidth`, `form.palette[0]`. */
  readonly at: string;
  readonly label: string;
  readonly type: 'float' | 'int' | 'bool' | 'string' | 'color' | 'vec2' | 'vec2i' | 'vec3' | 'vec4';
  readonly default: unknown;
}

type Settings = Readonly<Record<string, unknown>>;
type Walked = { fields: SettingField[]; read(props: Settings): unknown };

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const WHOLE = /(?:^|[a-z])(?:count|seed|rows?|columns?|cols?|steps?|samples?|octaves?)$/i;
const RESERVED = 'phase';

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
const isHex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value);
const isGroup = (value: unknown): value is Settings => !!value && typeof value === 'object' && !Array.isArray(value);

function hexToColor(hex: string): number[] {
  const digits = hex.length === 4 ? [...hex.slice(1)].map((digit) => digit + digit).join('') : hex.slice(1);
  return [0, 2, 4, 6].map((at) => (at < digits.length ? Math.round((parseInt(digits.slice(at, at + 2), 16) / 255) * 10_000) / 10_000 : 1));
}

function colorToHex(color: ArrayLike<number>): string {
  const bytes = Array.from(color, (value) => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0'));
  return `#${bytes.slice(0, 3).join('')}${bytes[3] && bytes[3] !== 'ff' ? bytes[3] : ''}`;
}

function walk(value: unknown, path: readonly string[], at: string): Walked {
  const prop = path.map((part, index) => (index ? capital(part) : part)).join('').replace(/[^A-Za-z0-9_]/g, '');
  const name = path[path.length - 1] ?? '';
  const label = path.length > 1 ? `${capital(words(path[0]!))}: ${path.slice(1).map(words).join(' ')}` : capital(words(name));
  const one = (type: SettingField['type'], initial: unknown, back: (stored: any) => unknown = (stored) => stored): Walked => ({
    fields: [{ prop, at, label, type, default: initial }],
    read: (props) => back(props[prop] ?? initial),
  });
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`settings.${at} is ${value}; write an ordinary number`);
    return one(Number.isInteger(value) && WHOLE.test(name) ? 'int' : 'float', value);
  }
  if (typeof value === 'boolean') return one('bool', value);
  if (isHex(value)) {
    // An unchanged colour comes back exactly as written.
    const own = colorToHex(hexToColor(value));
    return one('color', hexToColor(value), (stored) => { const hex = colorToHex(stored); return hex === own ? value : hex; });
  }
  if (typeof value === 'string') return one('string', value);
  if (isGroup(value)) {
    const parts = Object.entries(value).map(([key, item]) => [key, walk(item, [...path, key], at ? `${at}.${key}` : key)] as const);
    return {
      fields: parts.flatMap(([, part]) => part.fields),
      read: (props) => guard(Object.fromEntries(parts.map(([key, part]) => [key, part.read(props)])), at),
    };
  }
  if (Array.isArray(value)) {
    if (value.length && value.every(isHex)) {
      const parts = value.map((item, index) => walk(item, [...path, String(index + 1)], `${at}[${index}]`));
      return { fields: parts.flatMap((part) => part.fields), read: (props) => parts.map((part) => part.read(props)) };
    }
    if (value.length >= 2 && value.length <= 4 && value.every((item) => typeof item === 'number' && Number.isFinite(item))) {
      const pixels = value.length === 2 && /size$/i.test(name) && value.every(Number.isInteger);
      return one(pixels ? 'vec2i' : `vec${value.length as 2 | 3 | 4}`, value, (stored) => Array.from(stored));
    }
  }
  if (typeof value === 'function' || value === undefined) throw new Error(`settings.${at} is ${typeof value}; settings hold numbers, text, colours, booleans and lists of them`);
  return one('string', JSON.stringify(value), (stored) => {
    try { return JSON.parse(stored); }
    catch { throw new Error(`the ${prop} setting in the graph is not valid JSON: ${String(stored).slice(0, 60)}`); }
  });
}

/** A misspelt setting is an error naming it, not a NaN that quietly draws nothing. */
function guard<T extends object>(target: T, at: string): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      if (typeof key === 'string' && !(key in object) && key !== 'then' && key !== 'toJSON')
        throw new Error(`settings${at ? `.${at}` : ''} has no "${key}" (it has ${Object.keys(object).join(', ')})`);
      return Reflect.get(object, key, receiver);
    },
  });
}

/** Every setting as a node prop. Refuses two that would share a name. */
export function settingFields(settings: Settings): SettingField[] {
  const { fields } = walk(settings, [], '');
  const seen = new Map<string, string>([[RESERVED, 'the loop position']]);
  for (const { prop, at } of fields) {
    if (!/^[A-Za-z]/.test(prop)) throw new Error(`settings.${at}: start the name with a letter`);
    const other = seen.get(prop);
    if (other) throw new Error(`settings.${at} would be the graph setting "${prop}", which is ${other === 'the loop position' ? other : `also settings.${other}`}; rename it`);
    seen.set(prop, at);
  }
  return fields;
}

/** The settings as written in the file, with the node's own values in them. */
export function readSettings(settings: Settings, props: Settings): Settings {
  return walk(settings, [], '').read(props) as Settings;
}

/** Rows by header name. Quoted cells are handled; a column of plain numbers comes back as numbers, its empty cells as null. */
export function parseCsv(text: string): Record<string, any>[] {
  const table: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',' || char === '\n') {
      table[table.length - 1]!.push(cell);
      cell = '';
      if (char === '\n') table.push([]);
    } else cell += char;
  }
  table[table.length - 1]!.push(cell);
  const [header = [], ...rows] = table.filter((row) => row.some((value) => value.trim()));
  const names = header.map((name) => name.trim());
  const numeric = names.map((_, column) => {
    const filled = rows.map((row) => (row[column] ?? '').trim()).filter(Boolean);
    return filled.length > 0 && filled.every((value) => /^-?(?:0|[1-9]\d*)?(?:\.\d+)?$/.test(value) && value !== '-');
  });
  return rows.map((row) => Object.fromEntries(names.map((name, column) => {
    const value = (row[column] ?? '').trim();
    return [name, numeric[column] ? (value ? Number(value) : null) : value];
  })));
}

/** Seeded: `random()` is 0..1, `random(5)` 0..5, `random(2, 5)` 2..5. The same on every frame. */
export function seededRandom(seed: number): (from?: number, to?: number) => number {
  let state = Math.imul(Math.floor(seed) + 1, 0x9e3779b1) >>> 0;
  return (from, to) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    const value = ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    if (from === undefined) return value;
    return to === undefined ? value * from : from + value * (to - from);
  };
}

type ShadeValue = number | boolean | string | readonly number[];

/**
 * A full-canvas WGSL picture. The source has `fn color(p: vec2f, u: U) -> vec4f`
 * (p in pixels from the top left); `U` holds size, t and `values` by name.
 */
async function shade(context: ImageNodeContext, size: readonly [number, number], t: number, wgsl: string, values: Readonly<Record<string, ShadeValue>>): Promise<OffscreenCanvas> {
  const gpu = (context.capabilities as { gpu?: { device: GPUDevice } }).gpu;
  if (!gpu) throw new Error('shade needs the GPU; run this piece with "cascade piece", which switches it on');
  const entries = Object.entries({ size, t, ...values }).map(([name, value]) => {
    const numbers = isHex(value) ? hexToColor(value) : typeof value === 'number' || typeof value === 'boolean' ? [Number(value)] : Array.isArray(value) ? value as number[] : [];
    if (numbers.length < 1 || numbers.length > 4) throw new Error(`shade: ${name} must be a number, a hex colour or 2 to 4 numbers`);
    return { name, numbers };
  });
  const type = (length: number) => (length === 1 ? 'f32' : `vec${length}f`);
  const code = `${wgsl}
struct U { ${entries.map(({ name, numbers }) => `${name}: ${type(numbers.length)}`).join(', ')} }
@group(0) @binding(0) var<uniform> piece_raw: array<vec4f, ${entries.length}>;
@vertex fn piece_vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn piece_fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return color(at.xy, U(${entries.map(({ numbers }, index) => `piece_raw[${index}].${'xyzw'.slice(0, numbers.length)}`).join(', ')}));
}`;
  const { device } = gpu;
  // In an error scope: outside one the renderer also prints the whole shader.
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code });
  const problem = (await module.getCompilationInfo()).messages.find((message) => message.type === 'error');
  await device.popErrorScope();
  if (problem) {
    const text = code.split('\n')[problem.lineNum - 1]?.trim() ?? '';
    // `source` lets the command name the line in the piece file rather than the call.
    throw Object.assign(new Error(`WGSL: ${problem.message.split('\n')[0]} | ${text}`), { source: text });
  }
  const target = renderTarget(context, size[0], size[1], { key: 'piece.shade' });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] },
  });
  const raw = new Float32Array(entries.length * 4);
  entries.forEach(({ numbers }, index) => raw.set(numbers, index * 4));
  const uniforms = device.createBuffer({ size: raw.byteLength, usage: 0x40 | 0x8 });   // UNIFORM | COPY_DST
  try {
    device.queue.writeBuffer(uniforms, 0, raw);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniforms } }] }));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    const pixels = await readTexture(device, target);
    const { canvas, context: g } = surface(pixels.width, pixels.height);
    g.putImageData(new ImageData(new Uint8ClampedArray(pixels.data.buffer), pixels.width, pixels.height), 0, 0);
    return canvas;
  } finally { uniforms.destroy(); }
}

export interface DrawTools {
  readonly g: OffscreenCanvasRenderingContext2D;
  readonly w: number;
  readonly h: number;
  /** The settings, in the shape they were written, with the graph's values. */
  readonly s: any;
  /** Loop position, 0 up to (not including) 1. 0 for a still. */
  readonly t: number;
  readonly random: (from?: number, to?: number) => number;
  readonly csv: (path: string) => Promise<Record<string, any>[]>;
  readonly image: (path: string) => Promise<ImageBitmap>;
  readonly shade: (wgsl: string, values?: Readonly<Record<string, ShadeValue>>) => Promise<OffscreenCanvas>;
  /** The node's own context, for `registerFont`, `renderTarget` and the rest of `cascade/image` and `cascade/gpu`. */
  readonly context: ImageNodeContext;
}

export interface Piece {
  readonly settings: Settings;
  readonly film?: { readonly seconds: number; readonly fps?: number };
  readonly draw: (tools: DrawTools) => unknown;
  /** One line on why existing nodes don't do; kept in the generated node's definition. */
  readonly why?: string;
}

/** What the generated node's `execute` calls. */
export async function drawPiece(
  context: ImageNodeContext & { readonly nodeId: string; readonly props: object },
  piece: Piece,
): Promise<ImageRef> {
  try {
    const props = context.props as Settings;
    const s = readSettings(piece.settings, props) as any;
    const own = piece.settings as any;
    const [w, h] = (own.canvas?.size ? s.canvas.size : own.size ? s.size : [1080, 1080]) as [number, number];
    const background = own.canvas?.background ? s.canvas.background : own.background ? s.background : undefined;
    const seed = own.seed !== undefined ? s.seed : own.canvas?.seed !== undefined ? s.canvas.seed : 1;
    const t = Number(props[RESERVED] ?? 0);
    const { canvas, context: g } = surface(w, h);
    if (typeof background === 'string') {
      g.fillStyle = background;
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#000000';
    }
    await piece.draw({
      g, w, h, s, t, context,
      random: seededRandom(Number(seed)),
      csv: async (path) => parseCsv(new TextDecoder().decode(await readBytes(context, path))),
      image: (path) => readImage(context, path),
      shade: (wgsl, values = {}) => shade(context, [w, h], t, wgsl, values),
    });
    return await writeImage(context, canvas, `${context.nodeId}.png`);
  } catch (error) {
    // The run keeps only an error's message; the command needs its stack to name the line in the piece file.
    (globalThis as any)[Symbol.for('cascade.piece.failed')]?.(error);
    throw error;
  }
}
