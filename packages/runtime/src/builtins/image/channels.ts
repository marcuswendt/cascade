import type { NodeExecutionContext } from "@cascade/contracts";

import type { featherDefinition, invertDefinition, mergeChannelsDefinition, splitChannelsDefinition } from "./definitionsChannels.js";
import { gaussianBlur } from "./filters.js";
import { normalizeColor, output, readPlanar, writePixels } from "./io.js";
import { type FitMode, Planar, resizeToFit } from "./planar.js";

/**
 * Round 4's channel nodes: `SplitChannels`, `MergeChannels`, `Invert` and
 * `Feather`. Same working image as `library.ts`: a `Planar` in 0..1 floats,
 * written back as 8-bit RGBA. A channel travels as an opaque grey image.
 */

/** An opaque grey image holding one channel. */
function greyOf(width: number, height: number, values: Float32Array): Planar {
  const grey = Planar.rgba(width, height);
  for (let c = 0; c < 3; c++) grey.channels[c]!.set(values);
  grey.fill(3, 1);
  return grey;
}

// ---------------------------------------------------------------- Split

export function splitPlanar(source: Planar): Record<"red" | "green" | "blue" | "alpha" | "luma", Planar> {
  const rgba = source.toRGBA();
  const [r, g, b, a] = rgba.channels as [Float32Array, Float32Array, Float32Array, Float32Array];
  const luma = new Float32Array(r.length);
  for (let i = 0; i < luma.length; i++) luma[i] = 0.2126 * r[i]! + 0.7152 * g[i]! + 0.0722 * b[i]!;
  const { width, height } = rgba;
  return { red: greyOf(width, height, r), green: greyOf(width, height, g), blue: greyOf(width, height, b), alpha: greyOf(width, height, a), luma: greyOf(width, height, luma) };
}

export async function executeSplitChannels(context: NodeExecutionContext<typeof splitChannelsDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  const parts = splitPlanar(source);
  for (const port of ["red", "green", "blue", "alpha", "luma"] as const) {
    context.outputs[port].set(await writePixels(context, parts[port].toPixels(), port));
  }
}

// ---------------------------------------------------------------- Merge

/** Brightness of an image (Rec. 709 luma of its colour; alpha is not applied). */
function brightness(image: Planar): Float32Array {
  if (image.channelCount < 3) return image.channels[0]!;
  const [r, g, b] = image.channels as [Float32Array, Float32Array, Float32Array];
  const out = new Float32Array(r.length);
  for (let i = 0; i < out.length; i++) out[i] = 0.2126 * r[i]! + 0.7152 * g[i]! + 0.0722 * b[i]!;
  return out;
}

export function mergePlanar(
  base: Planar | null,
  channels: { readonly red: Planar | null; readonly green: Planar | null; readonly blue: Planar | null; readonly alpha: Planar | null },
  props: { readonly fill: unknown; readonly fit: string },
): Planar {
  const wired = [channels.red, channels.green, channels.blue, channels.alpha];
  const sizeSource = base ?? wired.find((image): image is Planar => image !== null) ?? null;
  const width = sizeSource ? sizeSource.width : 512;
  const height = sizeSource ? sizeSource.height : 512;
  const fill = normalizeColor(props.fill);
  const fills = [fill.r, fill.g, fill.b, fill.a];
  const baseRgba = base ? base.toRGBA() : null;
  const result = Planar.rgba(width, height);
  wired.forEach((image, c) => {
    const target = result.channels[c]!;
    if (image) {
      const fitted = image.width === width && image.height === height ? image : resizeToFit(image, width, height, props.fit as FitMode);
      target.set(brightness(fitted));
    } else if (baseRgba) {
      target.set(baseRgba.channels[c]!);
    } else {
      target.fill(fills[c]!);
    }
  });
  return result;
}

export async function executeMergeChannels(context: NodeExecutionContext<typeof mergeChannelsDefinition>): Promise<void> {
  const base = await readPlanar(context, context.inputs.image);
  const channels = {
    red: await readPlanar(context, context.inputs.red),
    green: await readPlanar(context, context.inputs.green),
    blue: await readPlanar(context, context.inputs.blue),
    alpha: await readPlanar(context, context.inputs.alpha),
  };
  await output(context, mergePlanar(base, channels, context.props));
}

// ---------------------------------------------------------------- Invert

export function invertPlanar(source: Planar, props: { readonly channels: string }): Planar {
  const result = source.toRGBA();
  const wanted = props.channels === "alpha" ? [3] : props.channels === "rgba" ? [0, 1, 2, 3] : [0, 1, 2];
  for (const c of wanted) {
    const channel = result.channels[c]!;
    for (let i = 0; i < channel.length; i++) channel[i] = 1 - channel[i]!;
  }
  return result;
}

export async function executeInvert(context: NodeExecutionContext<typeof invertDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, invertPlanar(source, context.props));
}

// ---------------------------------------------------------------- Feather

export function featherPlanar(source: Planar, props: { readonly radius: number; readonly target: string }): Planar {
  const rgba = source.toRGBA();
  if (props.radius <= 0) return rgba;
  if (props.target === "alpha") {
    const alpha = Planar.grayscale(rgba.width, rgba.height);
    alpha.channels[0]!.set(rgba.channels[3]!);
    rgba.channels[3]!.set(gaussianBlur(alpha, props.radius, false).channels[0]!);
    return rgba;
  }
  return gaussianBlur(rgba, props.radius, false);
}

export async function executeFeather(context: NodeExecutionContext<typeof featherDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, featherPlanar(source, context.props));
}
