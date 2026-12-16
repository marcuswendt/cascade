/**
 * "Open Studio" from an exported editor on another origin, and "Back to
 * Editor" from that Studio (plan v3 step 6, switch-plan Case B).
 *
 * Both pages are the same Studio bundle (the export is Studio frozen to Editor
 * mode), so building, sending, taking and applying a session is written once
 * here. The snapshot travels through the Studio server's /api/session
 * (server/src/routes/session.ts): POST it, get a short-lived one-use id,
 * navigate with `?session=<id>`, and the other side takes it.
 */
import {
  parseEditorSession, sessionUrl, studioOrigin, SESSION_UNDO_LIMIT,
  type CascadeDocument, type EditorSessionSnapshot, type JsonValue, type SessionCamera,
} from '../../packages/contracts/src/index.js';
import { createScene, editorGraphVersion, publishedValues, setPublishedValues } from '../../packages/runtime/src/editor/index.js';
import { detectCameraRig, isCameraPropName, readCamera, snapshotCamera } from './viewport/paramCamera';
import type { ViewBookmarks } from './viewport/viewMemory';

/** A Studio that has not answered by then is treated as absent: the link stays hidden. */
export const PROBE_TIMEOUT_MS = 1500;
type Fetch = typeof fetch;
type Doc = CascadeDocument & { nodes: { id: string; props?: Record<string, unknown> }[] };

/** Where "Open Studio" goes: the export's `--studio-url`, else `editor.studio.url`; null when neither is a bare origin. */
export function studioUrlFor(manifest: { studioUrl?: string } | null | undefined, document: { editor?: { studio?: { url?: unknown } } } | null | undefined): string | null {
  return studioOrigin(manifest?.studioUrl) ?? studioOrigin(document?.editor?.studio?.url);
}

/** Whether a Studio answers its session probe, and will take this page's origin, within the timeout. */
export async function probeStudio(base: string, options: { fetch?: Fetch; timeoutMs?: number } = {}): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? PROBE_TIMEOUT_MS);
  try {
    const response = await (options.fetch ?? fetch)(`${base}/api/session/probe`, { mode: 'cors', credentials: 'omit', signal: controller.signal });
    const body = response.ok ? await response.json() as { app?: string; session?: number } : null;
    return body?.app === 'cascade-studio' && body.session === 1;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Parameter cameras in the document: the camera props by name, with the node's bookmarks when it has any. */
export function cameraRows(document: Doc, bookmarks: (node: string) => ViewBookmarks | undefined = () => undefined): SessionCamera[] {
  return document.nodes.flatMap((node) => {
    const params = Object.entries(node.props ?? {}).map(([name, value]) => ({ name, value }));
    const rig = detectCameraRig(params);
    if (!rig) return [];
    const marks = bookmarks(node.id);
    const kept = marks && (marks.locked || marks.slots.some(Boolean)) ? { bookmarks: { slots: [...marks.slots], locked: marks.locked } } : {};
    return [{ node: node.id, values: snapshotCamera(rig, readCamera(rig, params)), ...kept }];
  });
}

export interface SessionInput {
  readonly document: CascadeDocument;
  readonly file: string;
  /** Earlier states of the document (the undo stack), oldest first. */
  readonly history?: readonly unknown[];
  readonly cameras?: readonly SessionCamera[];
  readonly preset?: string;
  readonly storedVersion?: string;
  readonly returnTo?: string;
  readonly now?: Date;
}

/** The snapshot of this page's session. Embedded files are left out; they stay in the page that has them. */
export function buildSession(input: SessionInput): EditorSessionSnapshot {
  const editor = input.document.editor;
  if (!editor) throw new Error('This graph declares no editor, so there is no session to hand over');
  const scene = createScene(input.document);
  const undo = (input.history ?? []).slice(-SESSION_UNDO_LIMIT).flatMap((past) => {
    try {
      const values = publishedValues(past as CascadeDocument);
      return [Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Record<string, JsonValue>];
    } catch { return []; }
  });
  return {
    format: 'cascade.session', version: 1,
    graph: { file: input.file, id: editor.id, version: editorGraphVersion(input.document) },
    scene: { ...scene, files: undefined },
    ...(input.preset ? { preset: input.preset } : {}),
    ...(input.storedVersion ? { storedVersion: input.storedVersion } : {}),
    ...(input.cameras?.length ? { cameras: input.cameras } : {}),
    ...(undo.length ? { undo } : {}),
    ...(input.returnTo ? { returnTo: withoutSession(input.returnTo) } : {}),
    createdAt: (input.now ?? new Date()).toISOString(),
  };
}

/** POST the snapshot to the Studio server at `base` ('' for this page's own); resolves to the session id. */
export async function sendSession(base: string, snapshot: EditorSessionSnapshot, f: Fetch = fetch): Promise<string> {
  const response = await f(`${base}/api/session`, {
    method: 'POST', mode: 'cors', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot),
  });
  const body = await response.json().catch(() => ({})) as { id?: string; error?: string };
  if (!response.ok || !body.id) throw new Error(body.error ?? `The Studio refused the session (HTTP ${response.status})`);
  return body.id;
}

/** Take a session once from the Studio server at `base`, validated. */
export async function takeSession(base: string, id: string, f: Fetch = fetch): Promise<EditorSessionSnapshot> {
  const response = await f(`${base}/api/session/${encodeURIComponent(id)}`, { mode: 'cors', credentials: 'omit' });
  const body = await response.json().catch(() => ({})) as { snapshot?: unknown; error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return parseEditorSession(body.snapshot);
}

/** The Studio page that opens the graph and takes the session. */
export function studioTarget(base: string, file: string, id: string): string {
  const url = new URL('/', base);
  url.searchParams.set('graph', file);
  url.searchParams.set('session', id);
  return url.toString();
}

/** `href` carrying `?session=<id>`; any earlier one replaced. */
export function withSession(href: string, id: string): string {
  if (!sessionUrl(href)) throw new Error(`Not a page to return to: ${href}`);
  const url = new URL(href);
  url.searchParams.set('session', id);
  return url.toString();
}

export function withoutSession(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('session');
  return url.toString();
}

export interface SessionPlan {
  /** Set when the session is for another editor: nothing is applied. */
  readonly refused?: string;
  readonly warnings: readonly string[];
  /** Undo steps are only meaningful on the same graph version. */
  readonly keepUndo: boolean;
}

/** The identity check: another editor is refused; another version of this one applies matching values and drops undo. */
export function planSession(document: CascadeDocument, snapshot: EditorSessionSnapshot): SessionPlan {
  const editor = document.editor;
  if (!editor) return { refused: 'This graph declares no editor, so the session has nothing to set.', warnings: [], keepUndo: false };
  if (editor.id !== snapshot.graph.id)
    return { refused: `The session is for editor "${snapshot.graph.id}", but this graph's editor is "${editor.id}". Nothing was changed.`, warnings: [], keepUndo: false };
  if (editorGraphVersion(document) !== snapshot.graph.version)
    return { warnings: ['The graph changed since this session was made: values are applied where the parameters still match, and the undo history was dropped.'], keepUndo: false };
  return { warnings: [], keepUndo: true };
}

/** Camera props written into the document, only for nodes it has, props it has, of the same kind, with a camera name. */
export function withCameras(document: CascadeDocument, cameras: readonly SessionCamera[]): CascadeDocument {
  const byNode = new Map(cameras.map((camera) => [camera.node, camera.values]));
  const nodes = (document as Doc).nodes.map((node) => {
    const values = byNode.get(node.id);
    if (!values || !node.props) return node;
    const props: Record<string, unknown> = { ...node.props };
    for (const [name, value] of Object.entries(values)) {
      const stored = props[name];
      const binding = stored !== null && typeof stored === 'object' && 'value' in (stored as object);
      const current = binding ? (stored as { value: unknown }).value : stored;
      if (!isCameraPropName(name) || typeof current !== typeof value) continue;
      props[name] = binding ? { ...(stored as object), value } : value;
    }
    return { ...node, props };
  });
  return { ...document, nodes } as CascadeDocument;
}

/** The undo stack rebuilt over the arrived document: each step is the document with that step's published values. */
export function undoDocuments(document: CascadeDocument, undo: EditorSessionSnapshot['undo'] = []): CascadeDocument[] {
  return undo.map((values) => setPublishedValues(document, values));
}
