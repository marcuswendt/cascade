import type { NodeExecutionContext } from "@cascade/contracts";

import { codecOf, type EncodeFormat, type IccProfile } from "./codec.js";
import type { exportBatchDefinition, iccProofDefinition } from "./definitionsLibrary.js";
import { imageReference, readPixels, writePixels } from "./io.js";

/**
 * `Export Batch` and `ICC Soft Proof`: the two Wave 3 nodes that need the
 * host's `assets.codec` (and, for the batch, `files`). Both fail with one clear
 * sentence on a host that lacks them.
 */

const EXTENSION: Record<EncodeFormat, string> = { png: "png", jpeg: "jpg", webp: "webp", tiff: "tif", avif: "avif" };

/** A file-name part: no folders, nothing a shell or a filesystem trips on. */
function safeName(value: string): string {
  return value.replace(/[^\w.\- ]+/g, "_").replace(/^\.+/, "").trim() || "image";
}

/** The name `{name}` stands for: the source file's, or the node id for a generated image. */
function sourceName(path: string, fallback: string): string {
  if (path.startsWith(".cascade-cache/")) return fallback;
  const base = path.split("/").pop() ?? fallback;
  const dot = base.lastIndexOf(".");
  return safeName(dot > 0 ? base.slice(0, dot) : base);
}

/** `{name}`, `{label}` (the label input, else the name), `{n}`, `{n:3}` (zero-padded) and `{format}` filled in; folders in a pattern are refused. */
export function fileNameFor(pattern: string, name: string, n: number, extension: string, label = ""): string {
  const filled = pattern
    .replace(/\{label\}/g, safeName(label || name))
    .replace(/\{name\}/g, name)
    .replace(/\{format\}/g, extension)
    .replace(/\{n(?::(\d+))?\}/g, (_match, pad?: string) => String(n).padStart(pad ? Number(pad) : 1, "0"));
  if (/[\\/]/.test(filled) || filled.includes("..")) {
    throw new Error(`cascade.image.ExportBatch: the name pattern "${pattern}" must be a file name, not a path (use the folder prop for folders)`);
  }
  return `${safeName(filled)}.${extension}`;
}

export async function executeExportBatch(context: NodeExecutionContext<typeof exportBatchDefinition>): Promise<void> {
  const { props, capabilities } = context;
  const assets = capabilities.assets;
  const codec = codecOf(assets, "cascade.image.ExportBatch");
  const references = [...context.inputs.images, ...(context.inputs.list ?? [])]
    .map(imageReference)
    .filter((reference): reference is { path: string } => reference !== null);
  const label = typeof context.inputs.label === "string" ? context.inputs.label : "";
  const folder = props.folder.replace(/\/+$/, "");
  const format = props.format as EncodeFormat;
  const written: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < references.length; index++) {
    const reference = references[index]!;
    const pixels = await readPixels(context, reference);
    const file = fileNameFor(props.pattern, sourceName(reference.path, context.nodeId), index + 1, EXTENSION[format], label);
    if (seen.has(file)) {
      throw new Error(`cascade.image.ExportBatch: two images would both be written as ${file}; add {n} to the name pattern`);
    }
    seen.add(file);
    const bytes = await codec.encode(pixels, {
      format,
      quality: props.quality,
      dpi: props.dpi,
      profile: props.icc as IccProfile,
      flatten: props.flatten,
      compression: props.compression,
      optimise: props.optimise,
    });
    const target = `${folder}/${file}`;
    await capabilities.files.write(target, bytes, { signal: context.signal });
    written.push(target);
  }
  context.outputs.list.set(written);
  context.outputs.count.set(written.length);
}

export async function executeIccProof(context: NodeExecutionContext<typeof iccProofDefinition>): Promise<void> {
  const reference = imageReference(context.inputs.image);
  if (!reference) return;
  const codec = codecOf(context.capabilities.assets, "cascade.image.IccProof");
  const pixels = await readPixels(context, reference);
  const proofed = await codec.softProof(pixels, { profile: context.props.profile as IccProfile });
  context.outputs.image.set(await writePixels(context, proofed));
}
