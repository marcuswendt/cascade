/**
 * The Gallery's pictures for `cascade export --studio --mode gallery`: each
 * preset applied to the graph and its view output cooked headless (the same
 * cook as `cascade run`), then shrunk to a JPEG under `gallery/`. A preset
 * that does not cook is reported and shows its name in the Gallery instead.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CascadeDocument, JsonValue } from '../../packages/contracts/src/index.js';
import { setPublishedValues } from '../../packages/runtime/src/editor/index.js';
import { ProjectRoot } from '../../server/src/project.js';
import { installHeadlessCanvas } from './headlessCanvas.js';
import { installProjectIo } from './headlessIo.js';
import { cookProjectGraph } from './projectRuntime.js';

const WIDTH = 480;

/** Writes `gallery/<n>.jpg` into `staging` for every preset that cooks; returns preset id -> page-relative path, and what failed. */
export async function bakeGalleryThumbnails(graphFile: string, staging: string): Promise<{ thumbnails: Record<string, string>; warnings: string[] }> {
  const document = JSON.parse(await fs.readFile(graphFile, "utf8")) as CascadeDocument;
  const editor = document.editor;
  const view = editor?.outputs?.find((output) => output.view) ?? editor?.outputs?.[0];
  const thumbnails: Record<string, string> = {};
  const warnings: string[] = [];
  if (!editor?.presets?.length || !view) return { thumbnails, warnings };
  const sharp = (await import('sharp')).default;
  await installHeadlessCanvas().catch(() => undefined);
  const project = new ProjectRoot(path.dirname(path.resolve(graphFile)));
  await fs.mkdir(path.join(staging, 'gallery'), { recursive: true });
  for (const [index, preset] of editor.presets.entries()) {
    const removeIo = installProjectIo(project);
    try {
      const applied = setPublishedValues(document, preset.values as Record<string, JsonValue>);
      const { outputs } = await cookProjectGraph(path.resolve(graphFile), applied, view.node).finally(removeIo);
      const value = outputs.get(view.node)?.get(view.port) as { path?: unknown } | undefined;
      if (typeof value?.path !== 'string') throw new Error(`${view.node}.${view.port} gave no image`);
      const name = `gallery/${index + 1}.jpg`;
      await sharp(project.resolve(value.path.replace(/^\.\//, ''))).resize({ width: WIDTH, withoutEnlargement: true }).jpeg({ quality: 82 }).toFile(path.join(staging, name));
      thumbnails[preset.id] = name;
    } catch (error) {
      warnings.push(`Gallery: preset ${preset.id} has no picture (${(error as Error).message.split('\n')[0]})`);
    }
  }
  return { thumbnails, warnings };
}
