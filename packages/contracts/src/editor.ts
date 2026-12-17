import { entryRuleIssues, validateRows, type InheritDeclaration, type PublishedOption, type VisibleRule } from "./editorRows.js";
import { validateEditorLists, type EditorList } from "./editorLists.js";
import type { EditorKeyIssue } from "./editorShared.js";
import { validateEditorLayout, type EditorFolder } from "./editorLayout.js";
import { validateEditorScripts, type EditorButton, type EditorLink } from "./editorScripts.js";
import type { JsonValue } from "./values.js";
import { gateRatio } from "./gate.js";

/**
 * The shareable editor a graph declares: which parameters someone else may
 * change, which outputs they may export, the presets they may start from, and
 * the assets that are allowed to leave the project with it.
 *
 * It sits beside `nodes` in the document, like Houdini's parameter interface on
 * a digital asset sits beside its network. The runtime ignores it: a published
 * parameter is an ordinary prop with a label, so a headless render, Studio and
 * the exported editor cook the same graph. Only `cascade export`, the editor
 * shell and scene files read it.
 *
 * Everything here is an allowlist. A parameter, output or asset that is not
 * named does not reach the exported site, and a scene file carries values for
 * named parameters only. That is the boundary a share relies on: an export is
 * the selected subgraph plus the selected assets, never the project.
 */
export interface EditorDeclaration {
  /** Stable identity of the editor, written into every scene. `cloud-type`. */
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  /** Group names in display order. Groups not listed follow, in first-use order. */
  readonly groups?: readonly string[];
  /** Groups that start closed until someone opens them: `Light`, or `Light/Fog` for a subgroup. */
  readonly collapsed?: readonly string[];
  /** Tab names in display order. The panel shows a tab bar once anything names a tab; rows naming none sit under the first. */
  readonly tabs?: readonly string[];
  /** Per-heading layout: a group's tab, an on/off switch in its header, and when it is greyed out. */
  readonly folders?: readonly EditorFolder[];
  readonly parameters?: readonly PublishedParameter[];
  /** Rows that are buttons: each runs declared actions on this editor's published parameters (editorScripts.ts). */
  readonly buttons?: readonly EditorButton[];
  /** One published parameter driving others (mirror, offset, scale, expression); a cycle is a declaration error. */
  readonly links?: readonly EditorLink[];
  readonly outputs?: readonly PublishedOutput[];
  readonly presets?: readonly EditorPreset[];
  /**
   * Project-relative files the author selects to ship. Literal asset values of
   * published parameters are included too; nothing else is. A path inside a
   * `licensed/` directory, a hidden file, or a gitignored file is refused.
   */
  readonly assets?: readonly string[];
  /**
   * Data-source nodes replaced by a snapshot of chosen values. A live source
   * (server, files, Python, shell or a `source: "live"` definition) still wired
   * into the exported subgraph fails the export.
   */
  readonly freeze?: readonly FrozenSource[];
  /** Optional project panel module that extends or replaces the generated UI. */
  readonly panel?: EditorPanelDeclaration;
  /** The read-only stage view. On unless the author turns it off. */
  readonly inspect?: boolean;
  /**
   * Fonts the exported editor ships and loads, in the page and in the engine
   * worker, so a panel or a canvas that names the family draws with it rather
   * than the system fallback. Open-licensed only: each one states its licence
   * (`OFL-1.1`), and a file under `licensed/` is refused like any other asset.
   */
  readonly fonts?: readonly EditorFont[];
  /**
   * Parameter ids a phone keeps in reach at the bottom sheet's lowest snap
   * point (the text, a Reroll). Defaults to the first text and seed parameters.
   */
  readonly peek?: readonly string[];
  /**
   * Values cooked while a slider is being dragged on a phone, for a quicker
   * preview: a lower density, say. They never enter a scene or an export, and
   * the real values cook again on release.
   */
  readonly draft?: Readonly<Record<string, JsonValue>>;
  /**
   * Opt-in Play/Pause. Playing steps the frame `cascade run --frames` steps,
   * from 1 to `frames` and round again, at `fps`; a frame that comes due while
   * the previous one is still cooking is skipped, never queued. Without it the
   * editor shows one frame and has no transport.
   */
  readonly playback?: EditorPlayback;
  /** Defaults the viewer may start from (camera, background, fit). Advisory: a viewer that has its own state keeps it. */
  readonly viewport?: EditorViewport;
  /** Named views a designer finds in the Viewer's Crops list; they can be applied, not renamed or deleted. */
  readonly crops?: readonly EditorCrop[];
  /** Named things someone can pick in the editor; picking one narrows the panel to its parameters. */
  readonly objects?: readonly EditorObject[];
  /** JSON-array props edited item by item (add, duplicate, reorder, one form per item). */
  readonly lists?: readonly EditorList[];
  /** Keys bound to published-parameter changes or presets while the editor has focus. */
  readonly shortcuts?: readonly EditorShortcut[];
  /** Restyles the editor panel only, never the rest of Studio or the viewer. */
  readonly theme?: EditorTheme;
  /** Where saved versions go. `local` (the browser) is built in; a host registers others by name. */
  readonly storage?: EditorStorageDeclaration;
  /** Plain text shown at the top of the editor panel. */
  readonly help?: string;
  /**
   * The Studio an exported editor may hand its session to ("Open Studio"),
   * shown only while that Studio answers. `cascade export --studio-url`
   * overrides it. The URL ships with the export, so it is public.
   */
  readonly studio?: Readonly<{ url: string }>;
}

export type Vec3Tuple = readonly [number, number, number];

export interface EditorViewport {
  readonly camera?: Readonly<{ position?: Vec3Tuple; target?: Vec3Tuple; fov?: number }>;
  /** A CSS colour behind the image. */
  readonly background?: string;
  readonly fit?: "contain" | "cover" | "actual";
}

export interface EditorCrop {
  readonly name: string;
  /** The node whose camera it sets. Without it, any node shown in the Viewer that has a camera. */
  readonly node?: string;
  /** Camera props by name (`yaw`, `pitch`, `camDist`). Props left out stay as they are. */
  readonly camera: Readonly<Record<string, number | string>>;
  /** Crop gate as `"4:5"`. Without it the gate is off. */
  readonly gate?: string;
}

function isCrop(value: unknown): value is EditorCrop {
  return isObject(value) && typeof value.name === "string" && value.name.trim() !== ""
    && (value.node === undefined || typeof value.node === "string")
    && isObject(value.camera) && Object.values(value.camera).every((v) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)))
    && (value.gate === undefined || (typeof value.gate === "string" && gateRatio(value.gate) !== null));
}

export interface EditorObject {
  readonly id: string;
  readonly label?: string;
  /** The node the object is, for a viewer that highlights or frames it. */
  readonly node?: string;
  /** Published parameter ids shown while the object is picked. */
  readonly parameters?: readonly string[];
  /** As on a published parameter: while it does not hold the object is not listed, and picking it falls back to Scene. */
  readonly visibleWhen?: VisibleRule;
  readonly help?: string;
}

/**
 * A key and what it does: apply `preset`, or change published parameter
 * `param` by `set` (a value), `step` (added to a number), `toggle` (a bool) or
 * `cycle` (moves a select that many choices along, wrapping: `Mod+ArrowRight`
 * `cycle: 1` is next, `-1` previous; choices are the published options, else
 * the prop's). Keys are `+`-joined: `Mod+ArrowUp`, `Shift+R`, `1` (`Mod` is ⌘ on a Mac, Ctrl elsewhere).
 */
export interface EditorShortcut {
  readonly key: string;
  readonly label?: string;
  readonly preset?: string;
  readonly param?: string;
  readonly set?: JsonValue;
  readonly step?: number;
  readonly toggle?: boolean;
  readonly cycle?: number;
  /**
   * With `cycle` and `param` naming an `editor.lists` id: cycles this select
   * field of the selected item. With no item selected, `param` is read as a
   * published parameter id as usual, and does nothing if there is none.
   */
  readonly field?: string;
  /** The list `field` belongs to, when it is not `param`: `param` is then the parameter that cycles with no item selected. */
  readonly list?: string;
}

/** CSS colours and a font family for the editor panel. */
export interface EditorTheme {
  readonly accent?: string;
  readonly background?: string;
  readonly text?: string;
  readonly muted?: string;
  readonly border?: string;
  readonly font?: string;
}

export interface EditorStorageDeclaration {
  /** Adapter name: `local`, or one a host registered (a database, a share service). */
  readonly adapter: string;
  /** Keeps one editor's versions apart from another's in the same store. Defaults to the editor id. */
  readonly namespace?: string;
  /** Passed to the adapter as it is; never secrets, since the declaration ships with the export. */
  readonly options?: Readonly<Record<string, JsonValue>>;
}

/** One saved scene in a store. Versions form a tree: `parent` is the version it was saved from. */
export interface EditorVersionInfo {
  readonly id: string;
  readonly parent?: string;
  /** The line of work it belongs to. A fork starts a new line from an existing version. */
  readonly line: string;
  readonly label?: string;
  readonly savedAt: string;
}

export interface EditorVersion extends EditorVersionInfo {
  readonly scene: CascadeScene;
}

/**
 * What an editor saves versions through. The editor shell knows only this;
 * the browser's localStorage is the reference adapter, and a host plugs in a
 * database by registering another one under the name `storage.adapter` gives.
 */
export interface EditorStorageAdapter {
  /** The order `move` set, then every version it does not cover, newest first. Without a `move`: newest first.*/
  list(): Promise<EditorVersionInfo[]>;
  load(id: string): Promise<EditorVersion | null>;
  /** A new version after `parent` on its line (or a new line when there is none). */
  save(scene: CascadeScene, options?: Readonly<{ parent?: string; label?: string }>): Promise<EditorVersionInfo>;
  /** A new line that starts from version `id`, holding a copy of its scene. */
  fork(id: string, label?: string): Promise<EditorVersionInfo>;
  /** Names a version; `null` removes the name. */
  label(id: string, label: string | null): Promise<EditorVersionInfo>;
  /**
   * Puts a version at `index` of `list()` (held inside it), keeps that order for
   * later sessions and returns the new list. A version saved afterwards has no
   * place in the order yet, so it lists after the ordered ones. Optional: a host
   * without it shows reordering disabled.
   */
  move?(id: string, index: number): Promise<EditorVersionInfo[]>;
  /**
   * Deletes a version. Its children take its `parent`, or become roots when it
   * had none, and keep their own line; a line with no versions left is gone.
   * Optional: a host without it shows Delete disabled.
   */
  remove?(id: string): Promise<void>;
}

const CSS_COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/+-]+\)|[a-z]+)$/i;
const FONT = /^[\w\s"',.-]+$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isVec3 = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === "number" && Number.isFinite(n));

/**
 * Checks `viewport`, `objects`, `shortcuts`, `theme`, `storage` and `help`
 * against their shapes and against the declaration's own parameter and
 * preset ids. Theme values must be plain colours and font names, since they
 * become CSS in the page.
 */
export function validateEditorKeys(editor: EditorDeclaration): EditorKeyIssue[] {
  const out: EditorKeyIssue[] = [];
  const error = (code: string, message: string) => out.push({ severity: "error", code: `editor/${code}`, message });
  const warn = (code: string, message: string) => out.push({ severity: "warning", code: `editor/${code}`, message });
  const params = new Set((editor.parameters ?? []).map((p) => p.id));
  const presets = new Set((editor.presets ?? []).map((p) => p.id));
  const { viewport, objects, shortcuts, theme, storage, help } = editor as unknown as Record<string, unknown>;
  if (viewport !== undefined) {
    if (!isObject(viewport)) error("viewport", "editor.viewport must be an object");
    else {
      const camera = viewport.camera;
      if (camera !== undefined && (!isObject(camera)
        || (camera.position !== undefined && !isVec3(camera.position))
        || (camera.target !== undefined && !isVec3(camera.target))
        || (camera.fov !== undefined && !(typeof camera.fov === "number" && camera.fov > 0 && camera.fov < 180))))
        error("viewport-camera", "editor.viewport.camera takes position and target as [x, y, z] and fov in degrees (0 to 180)");
      if (viewport.background !== undefined && !(typeof viewport.background === "string" && CSS_COLOR.test(viewport.background)))
        error("viewport-background", `editor.viewport.background must be a CSS colour, got ${JSON.stringify(viewport.background)}`);
      if (viewport.fit !== undefined && !["contain", "cover", "actual"].includes(viewport.fit as string))
        error("viewport-fit", `editor.viewport.fit must be contain, cover or actual, got ${JSON.stringify(viewport.fit)}`);
    }
  }
  const crops: unknown = editor.crops;
  if (crops !== undefined) {
    if (!Array.isArray(crops) || !crops.every(isCrop))
      error("crops", 'editor.crops must be a list of { "name": text, "camera": { prop: value }, "gate"?: "4:5", "node"?: id }');
    else if (new Set(crops.map((crop) => `${crop.node ?? ""}/${crop.name}`)).size < crops.length) error("duplicate-crop", "editor.crops uses a name twice");
  }
  if (objects !== undefined) {
    if (!Array.isArray(objects)) error("objects", "editor.objects must be a list");
    else {
      const seen = new Set<string>();
      const known = new Set<unknown>([...params, ...(Array.isArray(editor.lists) ? editor.lists : []).map((list) => list?.id)]);
      for (const object of objects as unknown[]) {
        if (!isObject(object) || typeof object.id !== "string" || !object.id) { error("objects", "Each editor object needs an id"); continue; }
        if (seen.has(object.id)) error("duplicate-object", `Object id ${object.id} is used twice`);
        seen.add(object.id);
        for (const id of (Array.isArray(object.parameters) ? object.parameters : []) as string[])
          if (!params.has(id)) warn("object-parameter", `Object ${object.id} shows unknown parameter ${id}`);
        for (const { severity, message } of entryRuleIssues(`Object ${object.id}`, object.visibleWhen, known))
          (severity === "error" ? error : warn)("visible-when", message);
      }
    }
  }
  if (shortcuts !== undefined) {
    if (!Array.isArray(shortcuts)) error("shortcuts", "editor.shortcuts must be a list");
    else {
      const keys = new Set<string>();
      for (const shortcut of shortcuts as unknown[]) {
        if (!isObject(shortcut) || typeof shortcut.key !== "string" || !shortcut.key.trim()) { error("shortcuts", "Each shortcut needs a key"); continue; }
        const key = normalizeShortcutKey(shortcut.key);
        if (keys.has(key)) error("duplicate-shortcut", `Shortcut ${shortcut.key} is bound twice`);
        keys.add(key);
        const actions = ["set", "step", "toggle", "cycle"].filter((name) => shortcut[name] !== undefined).length;
        if (typeof shortcut.preset === "string") {
          if (shortcut.param !== undefined || actions) error("shortcut-action", `Shortcut ${shortcut.key} names a preset and a parameter change`);
          else if (!presets.has(shortcut.preset)) error("shortcut-preset", `Shortcut ${shortcut.key} applies unknown preset ${shortcut.preset}`);
        } else if (typeof shortcut.param === "string") {
          // With `field`, param names a list: validateEditorLists checks it.
          if ((shortcut.field === undefined || shortcut.list !== undefined) && !params.has(shortcut.param)) error("shortcut-parameter", `Shortcut ${shortcut.key} changes unknown parameter ${shortcut.param}`);
          if (actions !== 1) error("shortcut-action", `Shortcut ${shortcut.key} needs exactly one of set, step, toggle or cycle`);
          if (shortcut.step !== undefined && !(typeof shortcut.step === "number" && Number.isFinite(shortcut.step)))
            error("shortcut-action", `Shortcut ${shortcut.key} steps by a number`);
          if (shortcut.cycle !== undefined && !(Number.isInteger(shortcut.cycle) && shortcut.cycle !== 0))
            error("shortcut-action", `Shortcut ${shortcut.key} cycles by a whole number of choices other than 0`);
        } else error("shortcut-action", `Shortcut ${shortcut.key} needs a preset or a param`);
      }
    }
  }
  if (theme !== undefined) {
    if (!isObject(theme)) error("theme", "editor.theme must be an object");
    else for (const [name, value] of Object.entries(theme)) {
      if (!["accent", "background", "text", "muted", "border", "font"].includes(name)) warn("theme", `editor.theme.${name} is not a theme key`);
      else if (typeof value !== "string" || !(name === "font" ? FONT : CSS_COLOR).test(value))
        error("theme-value", `editor.theme.${name} must be a plain ${name === "font" ? "font family list" : "CSS colour"}, got ${JSON.stringify(value)}`);
    }
  }
  if (storage !== undefined && !(isObject(storage) && typeof storage.adapter === "string" && storage.adapter
    && (storage.namespace === undefined || typeof storage.namespace === "string")
    && (storage.options === undefined || isObject(storage.options))))
    error("storage", 'editor.storage must be { "adapter": name, "namespace"?: string, "options"?: object }');
  out.push(...validateRows(editor.parameters ?? [], Array.isArray(editor.lists) ? editor.lists.map((list) => list?.id) : []));
  const collapsed: unknown = editor.collapsed;
  if (collapsed !== undefined) {
    const groups = new Set((editor.parameters ?? []).flatMap((p) => (!p.group ? [] : p.subgroup ? [p.group, `${p.group}/${p.subgroup}`] : [p.group])));
    if (!Array.isArray(collapsed) || collapsed.some((name) => typeof name !== "string")) error("collapsed", "editor.collapsed must be a list of group names");
    else for (const name of collapsed) if (!groups.has(name)) warn("collapsed", `editor.collapsed names unknown group ${JSON.stringify(name)}`);
  }
  if (help !== undefined && typeof help !== "string") error("help", "editor.help must be text");
  const studio = (editor as unknown as Record<string, unknown>).studio;
  if (studio !== undefined && !(isObject(studio) && studioOrigin(studio.url)))
    error("studio", 'editor.studio must be { "url": "https://studio.host:port" }: http(s), no credentials, path or query');
  out.push(...validateEditorLists(editor), ...validateEditorLayout(editor), ...validateEditorScripts(editor));
  return out;
}

/** The preset a write to an `appliesPresets` parameter stands for, or undefined: the write is an ordinary one. */
export function presetForChoice(editor: EditorDeclaration | undefined, change: Readonly<{ node: string; prop: string; value: unknown }>): EditorPreset | undefined {
  const parameter = editor?.parameters?.find((p) => p.appliesPresets && p.node === change.node && p.prop === change.prop);
  return parameter && editor?.presets?.find((preset) => preset.values[parameter.id] !== undefined && preset.values[parameter.id] === change.value);
}

/** A Studio link's origin (`https://host:port`), or null when it is not a bare http(s) origin. */
export function studioOrigin(value: unknown): string | null {
  const url = httpUrl(value);
  return url && /^\/?\??#?$/.test(url.rest) ? url.origin : null;
}

const HTTP_URL = /^(https?):\/\/([a-z0-9._~-]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?([/?#][^\s]*)?$/i;

/**
 * An absolute http(s) URL split into its origin (lower case, default port
 * dropped, as `URL.origin` gives it) and the rest, or null. Written without
 * the `URL` global, which this package's ES-only lib does not declare.
 * Credentials (`user@`), bad ports, whitespace and non-ASCII hosts are refused.
 */
export function httpUrl(value: unknown): { origin: string; rest: string } | null {
  const match = typeof value === "string" ? HTTP_URL.exec(value) : null;
  if (!match) return null;
  const scheme = match[1]!.toLowerCase(), host = match[2]!.toLowerCase(), port = match[3] === undefined ? undefined : Number(match[3]);
  if (port !== undefined && port > 65535) return null;
  const shown = port === undefined || port === (scheme === "https" ? 443 : 80) ? "" : `:${port}`;
  return { origin: `${scheme}://${host}${shown}`, rest: match[4] ?? "" };
}

/** `cmd+shift+r`, `Shift+Mod+R` and `Mod+Shift+R` are one binding: modifiers sorted, names as KeyboardEvent.key spells them. */
export function normalizeShortcutKey(key: string): string {
  const parts = key.split("+").map((part) => part.trim()).filter(Boolean);
  const last = parts.pop() ?? "";
  const alias: Record<string, string> = { cmd: "Mod", ctrl: "Mod", control: "Mod", meta: "Mod", mod: "Mod", shift: "Shift", alt: "Alt", option: "Alt" };
  const modifiers = [...new Set(parts.map((part) => alias[part.toLowerCase()] ?? part))].sort();
  return [...modifiers, last.length === 1 ? last.toUpperCase() : last].join("+");
}

export interface EditorPlayback {
  /** Frames per second: the tick rate and the run's `fps` (`$T`, `$FPS`). */
  readonly fps: number;
  /** Loop length: frames 1 to `frames`, like `cascade run --frames 1-<frames>`. */
  readonly frames: number;
}

export interface EditorFont {
  /** The CSS family name the project's code uses (`DM Mono`). */
  readonly family: string;
  /** Project-relative font file: `.woff2`, `.woff`, `.ttf` or `.otf`. */
  readonly file: string;
  /** SIL Open Font License. Anything else is refused at export. */
  readonly license: "OFL-1.1";
  readonly weight?: string | number;
  readonly style?: "normal" | "italic";
}

export type PublishedControl =
  | "number"
  | "slider"
  | "int"
  | "bool"
  | "select"
  | "text"
  | "textarea"
  | "color"
  | "file"
  | "seed"
  | "vec2";

export interface PublishedParameter {
  /** Scene key. Stable across renames of the node or the prop it targets. */
  readonly id: string;
  /** The node and prop whose value this parameter sets. */
  readonly node: string;
  readonly prop: string;
  readonly label?: string;
  readonly group?: string;
  readonly order?: number;
  readonly help?: string;
  readonly unit?: string;
  /** Overrides the control the prop's type implies. */
  readonly control?: PublishedControl;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** Select choices. An option with a `group` is drawn under that heading. */
  readonly options?: readonly PublishedOption<"string">[] | readonly PublishedOption<"float">[];
  /** File parameters: accepted extensions or media types (`.otf`, `image/*`). */
  readonly accept?: readonly string[];
  /**
   * File parameters: whether a dropped file may travel inside a scene.
   * `never` keeps it to a name and a hash (licensed fonts); `auto` embeds files
   * up to 2 MB. Dropped files never leave the viewer's browser otherwise.
   */
  readonly embed?: "never" | "auto";
  /** Shown only when other parameters have these values; a list must all hold, `{ any: [...] }` needs one. */
  readonly visibleWhen?: VisibleRule;
  /** Same shapes as `visibleWhen`: while it holds the row stays in view, greyed out and not editable. */
  readonly disabledWhen?: VisibleRule;
  /** The tab it sits under (one of `editor.tabs`); without it, its folder's tab, else the first. */
  readonly tab?: string;
  /** Number parameters in one group that share a row name are drawn on one line (X, Y, Z), titled by it. */
  readonly row?: string;
  /** A collapsible heading inside `group`. */
  readonly subgroup?: string;
  /** Blank means "as that parameter": drawn dimmed until edited, one click to revert. */
  readonly inherits?: InheritDeclaration;
  /**
   * Its choices stand for presets: picking one, or cycling to it, applies the
   * first preset whose `values` hold it under this id. The panel then leaves
   * out the preset buttons. A choice no preset holds is written as usual.
   */
  readonly appliesPresets?: boolean;
}

export type PublishedOutputFormat = "png" | "svg" | "json" | "text";

export interface PublishedOutput {
  readonly id: string;
  readonly node: string;
  readonly port: string;
  readonly label?: string;
  readonly format: PublishedOutputFormat;
  /** Download name; `{id}` and `{scene}` are replaced. */
  readonly filename?: string;
  /** Published parameter ids shown beside this output's button (dpi, ground). */
  readonly parameters?: readonly string[];
  /** The output shown in the viewer. One output should set it. */
  readonly view?: boolean;
}

export interface EditorPreset {
  readonly id: string;
  readonly label: string;
  /** Published parameter id to value. Missing parameters take their defaults. */
  readonly values: Readonly<Record<string, JsonValue>>;
  /** Parameters the preset leaves as they are (colour, pen) instead of resetting them. */
  readonly keep?: readonly string[];
  /**
   * Gallery tier. A core preset is drawn as a large tile ahead of the rest,
   * which follow under Experiments. `pinned: true`, `tier: "core"` and
   * `status: "core"` (a commons look's field) all mean core.
   */
  readonly tier?: EditorPresetTier;
  readonly pinned?: boolean;
  readonly status?: EditorPresetTier;
}

export type EditorPresetTier = "core" | "experiment";

/** True when a preset is declared core by any of `pinned`, `tier` or `status`. */
export function isCorePreset(preset: EditorPreset): boolean {
  return preset.pinned === true || preset.tier === "core" || preset.status === "core";
}

export interface FrozenSource {
  /** The live node the snapshot replaces. Everything upstream of it is dropped. */
  readonly node: string;
  readonly output: string;
  /** Project-relative snapshot written by `cascade freeze`. */
  readonly snapshot: string;
}

export interface EditorPanelDeclaration {
  /** Project-relative module exporting `mount(target, api)`. */
  readonly module: string;
  /** `extend` (default) mounts it above the generated parameters. */
  readonly placement?: "extend" | "replace";
}

/**
 * The project panel an `editor.panel` names. Studio's panel host loads
 * `panels/<name>/index.ts`, so only a module there can be shown in Studio.
 */
export function editorProjectPanel(panel: EditorPanelDeclaration | undefined): string | undefined {
  const match = panel?.module.replace(/^\.\//, "").match(/^panels\/([^/]+)(?:\/index\.(?:ts|js|svelte))?$/);
  return match?.[1];
}

/** What `cascade freeze` writes: exactly the chosen values, nothing else. */
export interface FrozenSnapshot {
  readonly format: "cascade.frozen";
  readonly version: 1;
  readonly node: string;
  readonly output: string;
  readonly fields: readonly string[];
  /** Fields the author marked as personal, flagged in every export plan. */
  readonly personal?: readonly string[];
  readonly value: JsonValue;
  /** Project-relative files the value refers to, copied beside the snapshot. */
  readonly files?: readonly string[];
  readonly frozenAt: string;
}

/**
 * A scene: what someone changed in an editor, as a file that opens onto the
 * same graph in Studio, the CLI or the exported editor.
 *
 * It holds published parameter values and the files the person dropped, and
 * nothing from the project. Version mismatches degrade: unknown parameters are
 * ignored with a warning, missing ones take the graph's defaults.
 */
export interface CascadeScene {
  readonly format: "cascade.scene";
  readonly version: 1;
  readonly graph: Readonly<{ id: string; version: string }>;
  readonly name?: string;
  readonly values: Readonly<Record<string, JsonValue>>;
  /** Files for `file` parameters, by parameter id. */
  readonly files?: Readonly<Record<string, SceneFile>>;
  readonly savedAt?: string;
}

export interface SceneFile {
  readonly name: string;
  readonly mediaType?: string;
  readonly size: number;
  /** Hex SHA-256 of the bytes, to match a file the receiver already has. */
  readonly sha256: string;
  /** Base64 bytes, present only when the parameter allows embedding. */
  readonly data?: string;
}

export const SCENE_EMBED_LIMIT = 2 * 1024 * 1024;
