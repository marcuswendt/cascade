import type { ImagePixels } from "@cascade/contracts";

import { featherPlanar, invertPlanar } from "./channels.js";
import { blend, boxBlur, gaussianBlur, maskCoverage, transformPlanar } from "./filters.js";
import type { CompositeProps, FitMode, PixelKernels, ResolutionMode, StackKernel, StackProps } from "./kernelTypes.js";
import { curvesPlanar, levelsPlanar } from "./library.js";
import { cropPlanar, StackAccumulator } from "./ops.js";
import { Planar, resample, resizeToFit, resolveOutputSize } from "./planar.js";

/**
 * The reference kernels: the float `Planar` loops every `cascade.image.*` node
 * ran before there was a kernel interface, now behind it. A node's pixels
 * become a `Planar` on the way in and 8-bit again on the way out, exactly as
 * they did when each node did it itself, so the golden images hold bit for bit.
 */

/** Pixels through a float operation and back. */
function through(source: ImagePixels, operation: (image: Planar) => Planar): Promise<ImagePixels> {
  return Promise.resolve(operation(Planar.fromPixels(source)).toPixels());
}

function composite(base: ImagePixels, layer: ImagePixels, mask: ImagePixels | null, props: CompositeProps): ImagePixels {
  const inputs = [Planar.fromPixels(base), Planar.fromPixels(layer)];
  const { width, height } = resolveOutputSize(props.outputResolution as ResolutionMode, inputs, props.customResolution as readonly [number, number]);
  const [baseImage, fitted] = inputs.map((buffer) =>
    buffer.width === width && buffer.height === height ? buffer : resizeToFit(buffer, width, height, props.fitMode as FitMode),
  ) as [Planar, Planar];
  // Place: offset (px, from the centre-aligned fit) and scale the layer on the canvas.
  const [placeX = 0, placeY = 0] = props.place;
  const placed =
    placeX !== 0 || placeY !== 0 || props.placeScale !== 1
      ? transformPlanar(fitted, {
          translate: [placeX, placeY], rotation: 0, scale: [props.placeScale, props.placeScale], uniformScale: true,
          pivot: "center", customPivot: [0.5, 0.5], filter: "bilinear", wrap: "transparent",
        })
      : fitted;
  let coverage: Float32Array | undefined;
  if (mask) {
    const image = Planar.fromPixels(mask);
    coverage = maskCoverage(image.width === width && image.height === height ? image : resizeToFit(image, width, height, "stretch"));
  }
  return blend(baseImage, placed, props.blendMode, props.opacity, coverage).toPixels();
}

function stack(props: StackProps): StackKernel {
  const accumulator = new StackAccumulator(props);
  return {
    async add(layer) {
      accumulator.add(Planar.fromPixels(layer));
    },
    async result() {
      return accumulator.result()?.toPixels() ?? null;
    },
  };
}

export const jsKernels: PixelKernels = {
  backend: "js",
  resample: (source, width, height) => through(source, (image) => resample(image, width, height)),
  fit: (source, width, height, mode) => through(source, (image) => resizeToFit(image, width, height, mode)),
  transform: (source, props) => through(source, (image) => transformPlanar(image, props)),
  crop: (source, props) => through(source, (image) => cropPlanar(image, props)),
  blur: (source, props) => through(source, (image) => (props.method === "gaussian" ? gaussianBlur(image, props.radius, props.wrapEdges) : boxBlur(image, props.radius, props.wrapEdges))),
  composite: async (base, layer, mask, props) => composite(base, layer, mask, props),
  stack,
  levels: (source, props) => through(source, (image) => levelsPlanar(image, props)),
  curves: (source, props) => through(source, (image) => curvesPlanar(image, props)),
  invert: (source, props) => through(source, (image) => invertPlanar(image, props)),
  feather: (source, props) => through(source, (image) => featherPlanar(image, props)),
};
