import type { CascadeScene } from "./editor.js";
import type { JsonValue } from "./values.js";

/**
 * A session handed from one page to another across origins: an exported
 * editor on a public site opening the same graph in a Studio on a tailnet, and
 * back (plan v3 step 6; switch-plan Case B).
 *
 * Inside one page the switch needs none of this, since Editor mode and Studio
 * share their stores. Across origins the snapshot goes to the Studio server,
 * which keeps it for a few minutes under an unguessable id that the URL
 * carries; the receiving page takes it once and applies it.
 *
 * It holds published values (as a scene), the camera props and bookmarks of
 * nodes with a parameter camera, the undo steps as published values, and the
 * preset or stored version the values came from. Never project files.
 */
export interface EditorSessionSnapshot {
  readonly format: "cascade.session";
  readonly version: 1;
  /** The graph file in the Studio's project, and the editor identity and version (`editorGraphVersion`). */
  readonly graph: Readonly<{ file: string; id: string; version: string }>;
  readonly scene: CascadeScene;
  /** The preset last applied, by id. */
  readonly preset?: string;
  /** The `editor.storage` version the values were opened from or saved as. */
  readonly storedVersion?: string;
  readonly cameras?: readonly SessionCamera[];
  /** Published values at each undo step, oldest first. Dropped on arrival when the graph version differs. */
  readonly undo?: readonly Readonly<Record<string, JsonValue>>[];
  /** The page that handed over, for "Back to Editor". The Studio server only accepts the sender's own origin or a configured editor origin. */
  readonly returnTo?: string;
  readonly createdAt: string;
}

/** A node whose camera is its props (paramCamera): the props by name, and its bookmark slots. */
export interface SessionCamera {
  readonly node: string;
  readonly values: Readonly<Record<string, number | string>>;
  readonly bookmarks?: Readonly<{ slots: readonly (Readonly<Record<string, number | string>> | null)[]; locked: boolean }>;
}

export const SESSION_FORMAT = "cascade.session";
/** How long the Studio server keeps a handed-over session. One use, then it is gone either way. */
export const SESSION_TTL_MS = 5 * 60_000;
export const SESSION_UNDO_LIMIT = 50;
const CAMERA_LIMIT = 16;
const NAME = /^[A-Za-z_][\w-]{0,63}$/;
/** Project-relative `.cascade` path: no leading slash, no `..`, no backslashes. */
const GRAPH_FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\w .@+-]+(?:\/[\w .@+-]+)*\.cascade$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isPlain = (value: unknown) => (typeof value === "number" && Number.isFinite(value)) || typeof value === "string";
const isPropMap = (value: unknown, limit = 32) => isObject(value) && Object.keys(value).length <= limit
  && Object.entries(value).every(([key, item]) => NAME.test(key) && isPlain(item) && (typeof item !== "string" || item.length <= 256));

/** An http(s) origin-rooted URL with no credentials, or null. What a Studio link and a return address must be. */
export function sessionUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Shape-check a session. Throws with the first problem; the receiver still resolves the scene against its own graph. */
export function parseEditorSession(input: unknown): EditorSessionSnapshot {
  const value = typeof input === "string" ? JSON.parse(input) as unknown : input;
  const fail = (message: string): never => { throw new Error(`Not a usable session: ${message}`); };
  if (!isObject(value)) return fail("not an object");
  if (value.format !== SESSION_FORMAT) fail(`format ${JSON.stringify(value.format)}`);
  if (value.version !== 1) fail(`version ${JSON.stringify(value.version)} (this Studio reads version 1)`);
  const graph = value.graph;
  if (!isObject(graph) || typeof graph.file !== "string" || !GRAPH_FILE.test(graph.file) || typeof graph.id !== "string" || !graph.id || typeof graph.version !== "string")
    fail("graph must name a project-relative .cascade file, an editor id and a version");
  const scene = value.scene;
  if (!isObject(scene) || scene.format !== "cascade.scene" || scene.version !== 1 || !isObject(scene.graph) || !isObject(scene.values))
    fail("scene must be a version 1 Cascade scene");
  for (const key of ["preset", "storedVersion"] as const)
    if (value[key] !== undefined && !(typeof value[key] === "string" && (value[key] as string).length <= 256)) fail(`${key} must be an id`);
  if (value.cameras !== undefined) {
    if (!Array.isArray(value.cameras) || value.cameras.length > CAMERA_LIMIT) fail(`cameras must be a list of at most ${CAMERA_LIMIT}`);
    for (const camera of value.cameras as unknown[]) {
      if (!isObject(camera) || typeof camera.node !== "string" || !camera.node || !isPropMap(camera.values)) fail("each camera needs a node and its props by name");
      const bookmarks = (camera as Record<string, unknown>).bookmarks;
      if (bookmarks !== undefined && !(isObject(bookmarks) && typeof bookmarks.locked === "boolean" && Array.isArray(bookmarks.slots)
        && bookmarks.slots.length <= 9 && bookmarks.slots.every((slot) => slot === null || isPropMap(slot))))
        fail("camera bookmarks are nine slots of props and a lock");
    }
  }
  if (value.undo !== undefined && !(Array.isArray(value.undo) && value.undo.length <= SESSION_UNDO_LIMIT && value.undo.every(isObject)))
    fail(`undo must be a list of at most ${SESSION_UNDO_LIMIT} value sets`);
  if (value.returnTo !== undefined && !sessionUrl(value.returnTo)) fail("returnTo must be an http(s) URL");
  if (typeof value.createdAt !== "string" || Number.isNaN(Date.parse(value.createdAt))) fail("createdAt must be a date");
  return value as unknown as EditorSessionSnapshot;
}
