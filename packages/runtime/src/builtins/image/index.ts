import type { NodeDefinition, NodeExecute } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";
import { featherDefinition, invertDefinition, mergeChannelsDefinition, splitChannelsDefinition } from "./definitionsChannels.js";
import {
  curvesDefinition,
  exportBatchDefinition,
  frameDefinition,
  iccProofDefinition,
  levelsDefinition,
  maskDefinition,
  vignetteDefinition,
} from "./definitionsLibrary.js";
import { diffDefinition, measureDefinition } from "./definitionsReview.js";
import {
  blurDefinition,
  cairnAssetDefinition,
  checkersDefinition,
  colorDefinition,
  compositeDefinition,
  contactSheetDefinition,
  cropDefinition,
  folderDefinition,
  stackDefinition,
  imageDefinition,
  noiseDefinition,
  normalMapDefinition,
  rampDefinition,
  resizeDefinition,
  textDefinition,
  transformDefinition,
} from "./definitions.js";

/**
 * `cascade.image.*`: the image library, in every host.
 *
 * Eleven nodes were Studio classes over `ImageNodeBase` until 2026-11-07, when
 * Marcus decided to port them (round 1 decision 4); the twelfth, the contact
 * sheet, was the first definition-v1 node here. The declarations are literal
 * and small, because this list sits in Studio's first-paint bundle with every
 * other built-in; each body loads behind a dynamic import the first time a node
 * of that kind cooks, so Studio pays for a node's pixel loop only when a graph
 * uses it. (`cascade ladder` imports the contact sheet's layout and drawing
 * from `contactSheet.ts` directly, for the same reason.)
 */
export * from "./definitions.js";
export * from "./definitionsLibrary.js";
export * from "./definitionsChannels.js";
export * from "./definitionsReview.js";

function lazy<D extends NodeDefinition>(
  name: string,
  definition: D,
  load: () => Promise<NodeExecute<D>>,
): DefinitionNodeRegistration<D> {
  return { kind: "definition-v1", moduleId: `cascade.image.${name}`, definition, loadExecute: load };
}

export const contactSheetRegistration = lazy("ContactSheet", contactSheetDefinition, async () => (await import("./contactSheet.js")).executeContactSheet);
export const colorRegistration = lazy("Color", colorDefinition, async () => (await import("./generators.js")).executeColor);
export const checkersRegistration = lazy("Checkers", checkersDefinition, async () => (await import("./generators.js")).executeCheckers);
export const noiseRegistration = lazy("Noise", noiseDefinition, async () => (await import("./generators.js")).executeNoise);
export const rampRegistration = lazy("Ramp", rampDefinition, async () => (await import("./generators.js")).executeRamp);
export const textRegistration = lazy("Text", textDefinition, async () => (await import("./text.js")).executeText);
export const imageRegistration = lazy("Image", imageDefinition, async () => (await import("./kernelNodes.js")).executeImage);
export const cairnAssetRegistration = lazy("CairnAsset", cairnAssetDefinition, async () => (await import("./kernelNodes.js")).executeCairnAsset);
export const blurRegistration =lazy("Blur", blurDefinition, async () => (await import("./kernelNodes.js")).executeBlur);
export const normalMapRegistration = lazy("NormalMap", normalMapDefinition, async () => (await import("./filters.js")).executeNormalMap);
export const resizeRegistration = lazy("Resize", resizeDefinition, async () => (await import("./kernelNodes.js")).executeResize);
export const transformRegistration = lazy("Transform", transformDefinition, async () => (await import("./kernelNodes.js")).executeTransform);
export const compositeRegistration = lazy("Composite", compositeDefinition, async () => (await import("./kernelNodes.js")).executeComposite);

export const cropRegistration = lazy("Crop", cropDefinition, async () => (await import("./kernelNodes.js")).executeCrop);
export const stackRegistration = lazy("Stack", stackDefinition, async () => (await import("./kernelNodes.js")).executeStack);
export const folderRegistration = lazy("Folder", folderDefinition, async () => (await import("./ops.js")).executeFolder);

export const exportBatchRegistration = lazy("ExportBatch", exportBatchDefinition, async () => (await import("./libraryOut.js")).executeExportBatch);
export const iccProofRegistration = lazy("IccProof", iccProofDefinition, async () => (await import("./libraryOut.js")).executeIccProof);
export const levelsRegistration = lazy("Levels", levelsDefinition, async () => (await import("./kernelNodes.js")).executeLevels);
export const curvesRegistration = lazy("Curves", curvesDefinition, async () => (await import("./kernelNodes.js")).executeCurves);
export const maskRegistration = lazy("Mask", maskDefinition, async () => (await import("./library.js")).executeMask);
export const vignetteRegistration = lazy("Vignette", vignetteDefinition, async () => (await import("./library.js")).executeVignette);
export const frameRegistration = lazy("Frame", frameDefinition, async () => (await import("./library.js")).executeFrame);

export const splitChannelsRegistration = lazy("SplitChannels", splitChannelsDefinition, async () => (await import("./channels.js")).executeSplitChannels);
export const mergeChannelsRegistration = lazy("MergeChannels", mergeChannelsDefinition, async () => (await import("./channels.js")).executeMergeChannels);
export const invertRegistration = lazy("Invert", invertDefinition, async () => (await import("./kernelNodes.js")).executeInvert);
export const featherRegistration = lazy("Feather", featherDefinition, async () => (await import("./kernelNodes.js")).executeFeather);

export const measureRegistration = lazy("Measure", measureDefinition, async () => (await import("./measure.js")).executeMeasure);
export const diffRegistration = lazy("Diff", diffDefinition, async () => (await import("./diff.js")).executeDiff);

export const imageNodeRegistrations: readonly DefinitionNodeRegistration[] =
  Object.freeze([
    exportBatchRegistration,
    iccProofRegistration,
    levelsRegistration,
    curvesRegistration,
    maskRegistration,
    splitChannelsRegistration,
    mergeChannelsRegistration,
    invertRegistration,
    featherRegistration,
    vignetteRegistration,
    frameRegistration,
    cropRegistration,
    stackRegistration,
    folderRegistration,
    colorRegistration,
    checkersRegistration,
    noiseRegistration,
    rampRegistration,
    textRegistration,
    imageRegistration,
    cairnAssetRegistration,
    blurRegistration,
    normalMapRegistration,
    resizeRegistration,
    transformRegistration,
    compositeRegistration,
    contactSheetRegistration,
    measureRegistration,
    diffRegistration,
  ] as DefinitionNodeRegistration[]);
