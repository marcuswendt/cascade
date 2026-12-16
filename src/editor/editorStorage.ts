/**
 * Version storage for Editor mode (`editor.storage`). The panel talks to an
 * `EditorStorageAdapter` only. `local` (the browser's localStorage) is the
 * reference adapter; a host registers others by name before the panel mounts
 * (a database, a share service), so nothing about any one backend lives here.
 */
import type {
  CascadeScene, EditorStorageAdapter, EditorStorageDeclaration, EditorVersion, EditorVersionInfo,
} from '../../packages/contracts/src/index.js';

type StorageFactory = (declaration: EditorStorageDeclaration, namespace: string) => EditorStorageAdapter;
type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

const factories = new Map<string, StorageFactory>([
  ['local', (_declaration, namespace) => localEditorStorage(namespace, globalThis.localStorage)],
]);

/** Makes `storage.adapter: name` resolve to this factory. A later registration replaces an earlier one. */
export function registerEditorStorage(name: string, factory: StorageFactory): void {
  factories.set(name, factory);
}

/** The adapter a declaration names, or null when it names none or one nobody registered. */
export function editorStorageFor(declaration: EditorStorageDeclaration | undefined, editorId: string): EditorStorageAdapter | null {
  const factory = declaration && factories.get(declaration.adapter);
  return factory ? factory(declaration, declaration.namespace ?? editorId) : null;
}

/** How the panel reads the current scene and opens a saved one; Studio's App sets it. */
export interface EditorSceneHost {
  scene(): Promise<CascadeScene>;
  apply(scene: CascadeScene): Promise<void>;
}
let host: EditorSceneHost | null = null;
export function setEditorSceneHost(next: EditorSceneHost | null): void { host = next; }
export function editorSceneHost(): EditorSceneHost | null { return host; }

/** Every version of one namespace as a single JSON list under `cascade.editor.<namespace>`. */
export function localEditorStorage(namespace: string, store: KeyValueStore, now = () => new Date()): EditorStorageAdapter {
  const key = `cascade.editor.${namespace}`;
  const read = (): EditorVersion[] => {
    try { return JSON.parse(store.getItem(key) ?? '[]') as EditorVersion[]; } catch { return []; }
  };
  const write = (versions: EditorVersion[]) => store.setItem(key, JSON.stringify(versions));
  const info = ({ scene: _scene, ...rest }: EditorVersion): EditorVersionInfo => rest;
  const add = (fields: Omit<EditorVersion, 'id' | 'savedAt'>): EditorVersionInfo => {
    const versions = read();
    const version: EditorVersion = { id: `v${versions.length + 1}-${now().getTime().toString(36)}`, savedAt: now().toISOString(), ...fields };
    write([...versions, version]);
    return info(version);
  };
  const find = (id: string) => {
    const version = read().find(candidate => candidate.id === id);
    if (!version) throw new Error(`No saved version ${id}`);
    return version;
  };
  return {
    async list() { return read().map(info).reverse(); },
    async load(id) { return read().find(version => version.id === id) ?? null; },
    async save(scene: CascadeScene, options = {}) {
      const parent = options.parent ? find(options.parent) : undefined;
      return add({ scene, parent: parent?.id, line: parent?.line ?? 'main', label: options.label });
    },
    async fork(id, label) {
      const from = find(id);
      return add({ scene: from.scene, parent: from.id, line: `fork-${read().length + 1}`, label });
    },
    async label(id, label) {
      find(id);
      const versions = read().map(version => version.id !== id ? version : { ...version, label: label ?? undefined });
      write(versions);
      return info(versions.find(version => version.id === id)!);
    },
  };
}
