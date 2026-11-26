import type { NodeExecutionContext } from "@cascade/contracts";

import type { cairnAssetDefinition, imageDefinition } from "./definitions.js";
import { imageReference, output, readPlanar } from "./io.js";
import { type Planar, resample } from "./planar.js";

interface ResolutionProps {
  readonly resolutionMode: string;
  readonly maxResolution: readonly number[];
  readonly fixedResolution: readonly number[];
}

/** The image at its own size, within a maximum, or at a fixed size. */
function applyResolution(source: Planar, props: ResolutionProps): Planar {
  if (props.resolutionMode === "original") return source;
  if (props.resolutionMode === "max") {
    const [maxWidth = 2048, maxHeight = 2048] = props.maxResolution;
    const aspect = source.width / source.height;
    let width = source.width;
    let height = source.height;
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
    return width !== source.width || height !== source.height ? resample(source, width, height) : source;
  }
  const [width = 512, height = 512] = props.fixedResolution;
  return resample(source, width, height);
}

/**
 * `cascade.image.Image` (labelled File): a project image, or the image wired
 * into it, at its own size, within a maximum, or at a fixed size.
 */
export async function executeImage(context: NodeExecutionContext<typeof imageDefinition>): Promise<void> {
  const { props } = context;
  const source = await readPlanar(context, imageReference(context.inputs.image) ?? imageReference(props.file));
  if (!source) return;
  await output(context, applyResolution(source, props));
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
  const source = await readPlanar(context, imageReference(found.path));
  if (!source) return;
  await output(context, applyResolution(source, props));
}
