// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CODE_EDITOR_INSTALL_HINT,
  createHostedCodeEditor,
  resetCodeEditorModule,
  type CodeEditorOptions,
} from '../src/editor/codeEditorHost';
import { resolveVendorDir, vendorAssets, vendorFile, WASM_VIPS_BROWSER_FILES } from '../server/src/vendorAssets';

const options = (overrides: Partial<CodeEditorOptions> = {}): CodeEditorOptions => ({
  value: 'export function execute() {}',
  readOnly: false,
  fontSize: 13,
  theme: 'vs',
  onChange: vi.fn(),
  onCompile: vi.fn(),
  onEscape: vi.fn(),
  onPackageSearch: vi.fn(),
  ...overrides,
});

describe('code editor host', () => {
  afterEach(() => {
    resetCodeEditorModule();
    document.body.innerHTML = '';
  });

  it('falls back to a textarea with the install hint when the package is missing', async () => {
    const container = document.createElement('div');
    const opts = options();
    const hosted = await createHostedCodeEditor(container, opts, () => Promise.reject(new Error('404')));
    expect(hosted.fallback).toBe(CODE_EDITOR_INSTALL_HINT);
    const area = container.querySelector('textarea')!;
    expect(area.value).toBe('export function execute() {}');

    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(opts.onCompile).toHaveBeenCalledOnce();
    expect(opts.onPackageSearch).toHaveBeenCalledOnce();
    expect(opts.onEscape).toHaveBeenCalledOnce();

    hosted.handle.setValue('a');
    area.setSelectionRange(1, 1);
    hosted.handle.insertText('b');
    expect(hosted.handle.getValue()).toBe('ab');
    expect(opts.onChange).toHaveBeenCalled();
    hosted.handle.dispose();
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('uses the package when its apiVersion matches, and refuses one that does not', async () => {
    const handle = { getValue: () => 'monaco' };
    const createCodeEditor = vi.fn(() => handle);
    const hosted = await createHostedCodeEditor(document.createElement('div'), options(), async () => ({ apiVersion: 1, createCodeEditor }));
    expect(hosted.fallback).toBeNull();
    expect(hosted.handle).toBe(handle);

    resetCodeEditorModule();
    const newer = await createHostedCodeEditor(document.createElement('div'), options(), async () => ({ apiVersion: 2, createCodeEditor }));
    expect(newer.fallback).toMatch(/API 2/);
    expect(createCodeEditor).toHaveBeenCalledOnce();
  });
});

describe('vendor assets', () => {
  it('finds a package in the project, beside the install, or in the repository, and nothing outside it', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vendor-'));
    const install = path.join(base, 'global', 'node_modules', '@field', 'cascade');
    fs.mkdirSync(install, { recursive: true });
    const project = path.join(base, 'project');
    fs.mkdirSync(project);
    expect(resolveVendorDir('code-editor', { projectRoot: project, installRoot: install })).toBeNull();

    const beside = path.join(base, 'global', 'node_modules', '@field', 'cascade-code-editor', 'dist');
    fs.mkdirSync(beside, { recursive: true });
    fs.writeFileSync(path.join(beside, 'index.js'), 'export const apiVersion = 1;');
    expect(resolveVendorDir('code-editor', { projectRoot: project, installRoot: install })).toBe(fs.realpathSync(beside));

    const local = path.join(project, 'node_modules', '@field', 'cascade-code-editor', 'dist');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'index.js'), '');
    const roots = { projectRoot: project, installRoot: install };
    expect(resolveVendorDir('code-editor', roots)).toBe(fs.realpathSync(local));
    expect(vendorFile('/vendor/code-editor/index.js', roots)).toBe(path.join(fs.realpathSync(local), 'index.js'));
    expect(vendorFile('/vendor/code-editor/..%2Fpackage.json', roots)).toBeNull();
    expect(vendorFile('/vendor/nope/index.js', roots)).toBeNull();
    expect(vendorFile('/vendor/__proto__/index.js', roots)).toBeNull();

    const repo = path.join(base, 'repo');
    fs.mkdirSync(path.join(repo, 'packages', 'code-editor', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'packages', 'code-editor', 'dist', 'index.js'), '');
    expect(resolveVendorDir('code-editor', { installRoot: repo })).toBe(fs.realpathSync(path.join(repo, 'packages', 'code-editor', 'dist')));
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('finds wasm-vips (an optional peer) in the project or beside a global install, never in the repository folder', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vendor-'));
    const install = path.join(base, 'global', 'node_modules', '@field', 'cascade');
    fs.mkdirSync(path.join(install, 'packages', 'wasm-vips', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(install, 'packages', 'wasm-vips', 'lib', 'vips-es6.js'), '');
    const project = path.join(base, 'project');
    fs.mkdirSync(project);
    const roots = { projectRoot: project, installRoot: install };
    expect(resolveVendorDir('wasm-vips', roots)).toBeNull();
    expect(vendorFile('/vendor/wasm-vips/vips.wasm', roots)).toBeNull();

    const global = path.join(base, 'global', 'node_modules', 'wasm-vips', 'lib');
    fs.mkdirSync(global, { recursive: true });
    for (const name of WASM_VIPS_BROWSER_FILES) fs.writeFileSync(path.join(global, name), name);
    expect(resolveVendorDir('wasm-vips', roots)).toBe(fs.realpathSync(global));
    expect(vendorFile('/vendor/wasm-vips/vips.wasm', roots)).toBe(path.join(fs.realpathSync(global), 'vips.wasm'));

    const local = path.join(project, 'node_modules', 'wasm-vips', 'lib');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'vips-es6.js'), '');
    expect(resolveVendorDir('wasm-vips', roots)).toBe(fs.realpathSync(local));
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('keeps a file fresh for ten seconds, so the libvips workers share one download, and never keeps a missing one', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vendor-'));
    const lib = path.join(base, 'node_modules', 'wasm-vips', 'lib');
    fs.mkdirSync(lib, { recursive: true });
    for (const name of WASM_VIPS_BROWSER_FILES) fs.writeFileSync(path.join(lib, name), name);
    const ask = (url: string) => {
      const headers: Record<string, string> = {};
      const res = { statusCode: 200, setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; }, end: vi.fn() };
      const next = vi.fn();
      vendorAssets(() => ({ projectRoot: base, installRoot: base }))({ method: 'HEAD', url } as never, res as never, next);
      return { status: res.statusCode, headers, next };
    };
    const worker = ask('/vendor/wasm-vips/vips-es6.js');
    expect(worker.status).toBe(200);
    expect(worker.headers['cache-control']).toBe('max-age=10, must-revalidate');
    expect(worker.headers['content-type']).toMatch(/^text\/javascript/);
    expect(ask('/vendor/code-editor/index.js')).toMatchObject({ status: 404, headers: { 'cache-control': 'no-store' } });
    expect(ask('/other.js').next).toHaveBeenCalledOnce();
    fs.rmSync(base, { recursive: true, force: true });
  });
});
