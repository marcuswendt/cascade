import type { ImagePixels } from "@cascade/contracts";

import type { BlurProps, CompositeProps, TransformProps } from "./kernelTypes.js";
import { resolveOutputSize, type ResolutionMode } from "./planar.js";

/**
 * What the two libvips backends (sharp in `cascade run`, wasm-vips in a
 * browser) share: the decisions calibrated against the JS reference kernels
 * (`tests/sharp-kernels.test.ts`, `tests/wasm-kernels.test.ts`) and the
 * geometry arithmetic. A backend turns a plan into its own libvips calls;
 * a `null` plan means the JS kernel answers. No library is imported here.
 */

/** Our blend names to libvips'; the rest stay on the JS kernel. */
const VIPS_BLENDS: Readonly<Record<string, string>> = {
  normal: "over", multiply: "multiply", screen: "screen", overlay: "overlay", darken: "darken", lighten: "lighten",
  "color-dodge": "colour-dodge", "color-burn": "colour-burn", "hard-light": "hard-light", "soft-light": "soft-light",
  difference: "difference", exclusion: "exclusion", add: "add", "linear-dodge": "add",
};

export const opaque = (pixels: ImagePixels): boolean => {
  const { data } = pixels;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  return true;
};

/** The top-left width x height of an image, transparent black where it is smaller (vips_affine returns the bounding box). */
export function frame(moved: ImagePixels, width: number, height: number): ImagePixels {
  if (moved.width === width && moved.height === height) return moved;
  const data = new Uint8ClampedArray(width * height * 4);
  const copy = Math.min(width, moved.width) * 4;
  for (let y = 0; y < Math.min(height, moved.height); y++) data.set(moved.data.subarray(y * moved.width * 4, y * moved.width * 4 + copy), y * width * 4);
  return { width, height, data };
}

/** The output window of vips_affine: the bounding box of the transformed frame, origin at its rounded corner. */
function affineWindow(matrix: readonly number[], width: number, height: number): { left: number; top: number } {
  const xs = [0, matrix[0]! * width, matrix[1]! * height, matrix[0]! * width + matrix[1]! * height];
  const ys = [0, matrix[2]! * width, matrix[3]! * height, matrix[2]! * width + matrix[3]! * height];
  // Rounded, not floored: sizes whose corner falls past .5 were a whole pixel out (scan-window, 2000x1500 and 1633x1225).
  return { left: Math.round(Math.min(...xs)), top: Math.round(Math.min(...ys)) };
}

export interface ResamplePlan {
  /** Catmull-Rom `resize`: the JS reference area-averages a shrink to half or less, and that is the libvips kernel nearest to it (scan-resize). */
  readonly shrinking: boolean;
  /** Otherwise an affine scale from the image corner (the JS reference point-samples bilinearly, unlike the centre-aligned `resize`); when
   *  enlarging, the edge pixels are copied two steps out first so the last row and column are not blended with the background, as the JS clamp does. */
  readonly upscaling: boolean;
  readonly matrix: readonly [number, number, number, number];
}

export function planResample(source: ImagePixels, width: number, height: number): ResamplePlan {
  return {
    shrinking: source.width / width >= 2 && source.height / height >= 2,
    upscaling: width > source.width || height > source.height,
    matrix: [width / source.width, 0, 0, height / source.height],
  };
}

export interface TransformPlan {
  readonly matrix: readonly [number, number, number, number];
  /** vips_affine returns the transformed frame's bounding box anchored at the destination origin: pad the source right and bottom with transparency until it covers the frame. */
  readonly padRight: number;
  readonly padBottom: number;
  /** The affine output offset for the padded source. */
  origin(paddedWidth: number, paddedHeight: number): { readonly odx: number; readonly ody: number };
}

/** Nearest, wrapped edges and extreme shrinks stay on the JS kernel (vips floors the sampled position where JS rounds it: scan-nearest). */
export function planTransform(width: number, height: number, props: TransformProps): TransformPlan | null {
  if (props.wrap !== "transparent" || props.filter !== "bilinear") return null;
  const [tx = 0, ty = 0] = props.translate;
  const sx = props.scale[0] ?? 1;
  const sy = props.uniformScale ? sx : (props.scale[1] ?? 1);
  const angle = (props.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Destination = pivot + translate + R(angle) S (source - pivot); libvips takes the forward matrix.
  const matrix = [cos * sx, -sin * sy, sin * sx, cos * sy] as const;
  const [px, py] = props.pivot === "custom" ? [props.customPivot[0]! * width, props.customPivot[1]! * height]
    : [props.pivot.includes("right") ? width : props.pivot.includes("left") ? 0 : width / 2, props.pivot.includes("bottom") ? height : props.pivot.includes("top") ? 0 : height / 2];
  const extentX = Math.abs(matrix[0]) * width + Math.abs(matrix[1]) * height;
  const extentY = Math.abs(matrix[2]) * width + Math.abs(matrix[3]) * height;
  const grow = Math.max(1, (width + 2) / Math.max(extentX, 1e-6), (height + 2) / Math.max(extentY, 1e-6));
  if (grow > 4) return null;
  return {
    matrix,
    padRight: grow > 1 ? Math.ceil(width * grow) - width : 0,
    padBottom: grow > 1 ? Math.ceil(height * grow) - height : 0,
    origin(paddedWidth, paddedHeight) {
      const window = affineWindow(matrix, paddedWidth, paddedHeight);
      return { odx: px + tx - (matrix[0] * px + matrix[1] * py) + window.left, ody: py + ty - (matrix[2] * px + matrix[3] * py) + window.top };
    },
  };
}

/** The sigma, or null for the JS kernel (wrapped edges, no radius, below libvips' useful range). The box method is a three-pass Gaussian of sigma = radius; the gaussian method's sigma is radius / 3. */
export function planBlur(props: BlurProps): number | null {
  const sigma = props.method === "gaussian" ? props.radius / 3 : props.radius;
  return props.wrapEdges || props.radius <= 0 || sigma < 0.3 ? null : sigma;
}

export function planFeather(props: { readonly radius: number }): number | null {
  const sigma = props.radius / 3;
  return props.radius <= 0 || sigma < 0.3 ? null : sigma;
}

export interface CompositePlan {
  readonly mode: string;
  readonly width: number;
  readonly height: number;
  readonly cover: boolean;
  /** The layer's Transform when it is moved or scaled, else null. */
  readonly placement: TransformProps | null;
}

/** Null (JS kernel): masks, exotic blends, fit and native placement, and a base with transparency (libvips blends it premultiplied). */
export function planComposite(base: ImagePixels, layer: ImagePixels, mask: ImagePixels | null, props: CompositeProps): CompositePlan | null {
  const mode = VIPS_BLENDS[props.blendMode];
  const fits = props.fitMode === "fill" || props.fitMode === "stretch";
  if (!mode || mask || !fits || !opaque(base)) return null;
  const { width, height } = resolveOutputSize(props.outputResolution as ResolutionMode, [base, layer] as never, props.customResolution as [number, number]);
  const [placeX = 0, placeY = 0] = props.place;
  const moved = placeX !== 0 || placeY !== 0 || props.placeScale !== 1;
  return {
    mode, width, height, cover: props.fitMode === "fill",
    placement: moved ? { translate: [placeX, placeY], rotation: 0, scale: [props.placeScale, props.placeScale], uniformScale: true, pivot: "center", customPivot: [0.5, 0.5], filter: "bilinear", wrap: "transparent" } : null,
  };
}
