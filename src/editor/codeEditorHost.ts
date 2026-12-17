/**
 * The code panel's editor, from @field/cascade-code-editor when it is
 * installed and a plain monospace textarea when it is not.
 *
 * Monaco is not part of @field/cascade any more: it and its TypeScript worker
 * were most of what the package shipped. The server finds the editor package
 * at serve time (server/src/vendorAssets.ts) and serves its dist/ under
 * /vendor/code-editor/; this loads index.js from there at runtime, so the
 * Studio bundle never references Monaco. A missing package, a failed load or
 * an `apiVersion` this build does not speak all land on the textarea, with a
 * one-line hint saying what to install.
 */

/** The @field/cascade-code-editor API this build speaks (its `apiVersion`). */
export const CODE_EDITOR_API_VERSION = 1;

export const CODE_EDITOR_INSTALL_HINT = 'Plain editor: npm install @field/cascade-code-editor for TypeScript highlighting and completion.';

export type CodeEditorTheme = 'vs' | 'vs-dark';

export interface CodeEditorOptions {
  value: string;
  readOnly: boolean;
  fontSize: number;
  theme: CodeEditorTheme;
  extraLib?: { content: string; filePath: string };
  onChange(): void;
  onCompile(): void;
  onEscape(): void;
  onPackageSearch(): void;
}

export interface CodeEditorHandle {
  getValue(): string;
  setValue(value: string): void;
  insertText(text: string): void;
  focus(): void;
  setFontSize(px: number): void;
  setTheme(theme: CodeEditorTheme): void;
  dispose(): void;
}

interface CodeEditorModule {
  apiVersion: number;
  createCodeEditor(container: HTMLElement, options: CodeEditorOptions): CodeEditorHandle;
}

export interface HostedCodeEditor {
  handle: CodeEditorHandle;
  /** Null for Monaco; the install hint (or why it did not load) for the textarea. */
  fallback: string | null;
}

/** Where the server mounts the package. Relative to this module in a build (dist/assets/ -> /vendor/), absolute under the Vite dev server. */
export function codeEditorUrl(): string {
  return new URL(import.meta.env?.DEV ? '/vendor/code-editor/index.js' : '../vendor/code-editor/index.js', import.meta.url).href;
}

let loading: Promise<CodeEditorModule | string> | null = null;

/** The package module, or the reason the plain editor is used instead. Loaded once per page. */
export function loadCodeEditorModule(
  importer: (url: string) => Promise<unknown> = (url) => import(/* @vite-ignore */ url),
): Promise<CodeEditorModule | string> {
  loading ??= importer(codeEditorUrl()).then(
    (loaded) => {
      const module = loaded as Partial<CodeEditorModule>;
      if (typeof module.createCodeEditor !== 'function') return CODE_EDITOR_INSTALL_HINT;
      if (module.apiVersion !== CODE_EDITOR_API_VERSION) {
        return `Plain editor: @field/cascade-code-editor speaks API ${String(module.apiVersion)}, this Cascade needs ${CODE_EDITOR_API_VERSION}; install the matching version.`;
      }
      return module as CodeEditorModule;
    },
    () => CODE_EDITOR_INSTALL_HINT,
  );
  return loading;
}

/** For tests: forget the loaded module. */
export function resetCodeEditorModule(): void {
  loading = null;
}

/** Monaco when the package loads, otherwise a textarea with the same handle. */
export async function createHostedCodeEditor(
  container: HTMLElement,
  options: CodeEditorOptions,
  importer?: (url: string) => Promise<unknown>,
): Promise<HostedCodeEditor> {
  const loaded = await loadCodeEditorModule(importer);
  if (typeof loaded !== 'string') {
    try {
      return { handle: loaded.createCodeEditor(container, options), fallback: null };
    } catch (error) {
      console.warn('[cascade] code editor package failed, using the plain editor:', error);
    }
  }
  return { handle: createPlainEditor(container, options), fallback: typeof loaded === 'string' ? loaded : CODE_EDITOR_INSTALL_HINT };
}

/** A monospace textarea behind the same handle: Shift+Enter compiles, Escape closes, Cmd/Ctrl+K searches packages, Tab indents. */
export function createPlainEditor(container: HTMLElement, options: CodeEditorOptions): CodeEditorHandle {
  const area = document.createElement('textarea');
  area.className = 'plain-code-editor';
  area.spellcheck = false;
  area.value = options.value;
  area.readOnly = options.readOnly;
  area.setAttribute('aria-label', 'Node code');
  Object.assign(area.style, {
    width: '100%',
    height: '100%',
    boxSizing: 'border-box',
    resize: 'none',
    border: '0',
    outline: 'none',
    padding: '8px 12px',
    margin: '0',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: `${options.fontSize}px`,
    lineHeight: '1.5',
    tabSize: '2',
    whiteSpace: 'pre',
    background: 'transparent',
    color: 'inherit',
  });
  const insert = (text: string) => {
    const { selectionStart: start, selectionEnd: end } = area;
    area.setRangeText(text, start, end, 'end');
    area.dispatchEvent(new Event('input'));
  };
  area.addEventListener('input', () => options.onChange());
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); options.onCompile(); }
    else if (event.key === 'Escape') { event.preventDefault(); options.onEscape(); }
    else if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); options.onPackageSearch(); }
    else if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey && !area.readOnly) { event.preventDefault(); insert('  '); }
  });
  container.appendChild(area);
  return {
    getValue: () => area.value,
    setValue: (value) => { area.value = value; },
    insertText(text) {
      if (area.readOnly) return;
      insert(text);
      area.focus();
    },
    focus: () => area.focus(),
    setFontSize: (px) => { area.style.fontSize = `${px}px`; },
    setTheme: () => {},
    dispose: () => area.remove(),
  };
}
