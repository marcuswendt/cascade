import type { ImagePixels, NodeExecutionContext } from "@cascade/contracts";

import type {
  blurDefinition,
  cairnAssetDefinition,
  compositeDefinition,
  cropDefinition,
  imageDefinition,
  resizeDefinition,
  stackDefinition,
  transformDefinition,
} from "./definitions.js";
import type { curvesDefinition, levelsDefinition } from "./definitionsLibrary.js";
import type { featherDefinition, invertDefinition } from "./definitionsChannels.js";
import { imageReference, readPixels, writePixels, type ImageNodeContext } from "./io.js";
import { kernelsOf } from "./kernels.js";
import type { FitMode, PixelKernels } from "./kernelTypes.js";

/**
 * The image nodes that run on the pixel kernels (`kernels.ts`): each reads
 * 8-bit pixels, hands them to the host's kernel and stores what comes back.
 * None of them touches the float working image; whether a kernel is JS or
 * libvips is the host's business. An unwired input leaves the output unset.
 */

type ImageOut = { readonly outputs: { readonly image: { set(value: unknown): void } } };
type Cook = ImageNodeContext & ImageOut & { readonly capabilities: { readonly assets: NonNullable<ImageNodeContext["capabilities"]["assets"]> } };

/** The pixels of an image input, or null when nothing is wired. */
async function pixelsOf(context: ImageNodeContext, value: unknown): Promise<ImagePixels | null> {
  const reference = imageReference(value);
  return reference ? readPixels(context, reference) : null;
}

/** One image in, one image out, through one kernel call. */
async function unary<P>(
  context: Cook & { readonly inputs: { readonly image: unknown }; readonly props: P },
  run: (kernels: PixelKernels, pixels: ImagePixels, props: P) => Promise<ImagePixels>,
): Promise<void> {
  const pixels = await pixelsOf(context, context.inputs.image);
  if (!pixels) return;
  context.outputs.image.set(await writePixels(context, await run(kernelsOf(context.capabilities.assets), pixels, context.props)));
}


export const executeBlur = (context: NodeExecutionContext<typeof blurDefinition>) => unary(context, (k, p, props) => k.blur(p, props));
export const executeTransform = (context: NodeExecutionContext<typeof transformDefinition>) => unary(context, (k, p, props) => k.transform(p, props));
export const executeCrop = (context: NodeExecutionContext<typeof cropDefinition>) => unary(context, (k, p, props) => k.crop(p, props));
export const executeLevels = (context: NodeExecutionContext<typeof levelsDefinition>) => unary(context, (k, p, props) => k.levels(p, props));
export const executeCurves = (context: NodeExecutionContext<typeof curvesDefinition>) => unary(context, (k, p, props) => k.curves(p, props));
export const executeInvert = (context: NodeExecutionContext<typeof invertDefinition>) => unary(context, (k, p, props) => k.invert(p, props));
export const executeFeather = (context: NodeExecutionContext<typeof featherDefinition>) => unary(context, (k, p, props) => k.feather(p, props));

export const executeResize = (context: NodeExecutionContext<typeof resizeDefinition>) =>
  unary(context, (kernels, pixels, props: NodeExecutionContext<typeof resizeDefinition>["props"]) => {
    const scaled = props.mode === "scale";
    return kernels.resample(pixels, scaled ? Math.round(pixels.width * props.scale) : props.width, scaled ? Math.round(pixels.height * props.scale) : props.height);
  });

export async function executeComposite(context: NodeExecutionContext<typeof compositeDefinition>): Promise<void> {
  const base = await pixelsOf(context, context.inputs.image1);
  const layer = await pixelsOf(context, context.inputs.image2);
  if (!base || !layer) return;
  const mask = await pixelsOf(context, context.inputs.mask);
  const result = await kernelsOf(context.capabilities.assets).composite(base, layer, mask, context.props);
  context.outputs.image.set(await writePixels(context, result));
}

export async function executeStack(context: NodeExecutionContext<typeof stackDefinition>): Promise<void> {
  const { props } = context;
  const references = [...context.inputs.images, ...(context.inputs.list ?? [])]
    .map(imageReference)
    .filter((reference): reference is { path: string } => reference !== null);
  const kernels = kernelsOf(context.capabilities.assets);
  let stack: ReturnType<PixelKernels["stack"]> | null = null;
  for (const reference of references) {
    const layer = await readPixels(context, reference);
    if (!stack) {
      const [w, h] = props.size as [number, number];
      stack = kernels.stack({
        mode: props.mode,
        opacity: props.opacity,
        width: w > 0 ? w : layer.width,
        height: h > 0 ? h : layer.height,
        fitMode: props.fitMode as FitMode,
        background: props.background as unknown as readonly number[],
        step: props.step as readonly number[],
      });
    }
    await stack.add(layer);
  }
  const result = await stack?.result();
  if (result) context.outputs.image.set(await writePixels(context, result));
}

// ---------------------------------------------------------------- Image

interface ResolutionProps {
  readonly resolutionMode: string;
  readonly maxResolution: readonly number[];
  readonly fixedResolution: readonly number[];
}

/** The image at its own size (the pixels pass straight through), within a maximum, or at a fixed size. */
async function applyResolution(kernels: PixelKernels, source: ImagePixels, props: ResolutionProps): Promise<ImagePixels> {
  if (props.resolutionMode === "original") return source;
  let width: number;
  let height: number;
  if (props.resolutionMode === "max") {
    const [maxWidth = 2048, maxHeight = 2048] = props.maxResolution;
    const aspect = source.width / source.height;
    width = source.width;
    height = source.height;
    if (width > maxWidth) {
      width = maxWidth;
      height = maxWidth / aspect;
    }
    if (height > maxHeight) {
      height = maxHeight;
      width = maxHeight * aspect;
    }
    width = Math.round(width);
    height = Math.round(height);
  } else {
    [width = 512, height = 512] = props.fixedResolution;
  }
  return width === source.width && height === source.height ? source : kernels.resample(source, width, height);
}

/**
 * `cascade.image.Image` (labelled File): a project image, or the image wired
 * into it, at its own size, within a maximum, or at a fixed size.
 */
export async function executeImage(context: NodeExecutionContext<typeof imageDefinition>): Promise<void> {
  const { props } = context;
  const source = await pixelsOf(context, imageReference(context.inputs.image) ?? imageReference(props.file));
  if (!source) return;
  context.outputs.image.set(await writePixels(context, await applyResolution(kernelsOf(context.capabilities.assets), source, props)));
}

/**
 * `cascade.image.CairnAsset`: the same image, found by Cairn address. The host
 * resolves the address to a project-readable file (`assets.resolve`); Studio
 * has no resolver and says so.
 */
export async function executeCairnAsset(context: NodeExecutionContext<typeof cairnAssetDefinition>): Promise<void> {
  const { props } = context;
  const address = props.address.trim();
  if (!address) return;
  const resolve = context.capabilities.assets.resolve;
  if (!resolve) {
    throw new Error("cascade.image.CairnAsset: this host cannot resolve Cairn assets (headless `cascade run` and the MCP can; Studio cannot yet)");
  }
  const found = await resolve(address);
  const source = await pixelsOf(context, imageReference(found.path));
  if (!source) return;
  context.outputs.image.set(await writePixels(context, await applyResolution(kernelsOf(context.capabilities.assets), source, props)));
}
