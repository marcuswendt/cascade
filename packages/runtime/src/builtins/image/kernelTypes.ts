import type { ImagePixels } from "@cascade/contracts";

/**
 * The pixel kernels: what a host must be able to do to 8-bit RGBA, behind one
 * interface. The JS kernels (`kernelsJs.ts`) are the reference and the
 * fallback; a host with a faster implementation (libvips through sharp in
 * `cascade run` and the MCP, wasm-vips in a browser) hands over `Partial`
 * overrides on `assets.kernels` and the nodes pick them up through
 * `kernelsOf` (`kernels.ts`). Nodes see pixels in and pixels out: the float
 * working image (`Planar`) is the JS kernels' private business.
 */

export type FitMode = "fill" | "fit" | "stretch" | "native";
export type ResolutionMode = "input" | "input1" | "input2" | "largest" | "smallest" | "custom";

export interface BlurProps {
  readonly method: string;
  readonly radius: number;
  readonly wrapEdges: boolean;
}

export interface TransformProps {
  readonly translate: readonly number[];
  readonly rotation: number;
  readonly scale: readonly number[];
  readonly uniformScale: boolean;
  readonly pivot: string;
  readonly customPivot: readonly number[];
  readonly filter: string;
  readonly wrap: string;
}

export interface CropProps {
  readonly mode: string;
  readonly rect: readonly number[];
  readonly size: readonly number[];
  readonly focus: readonly number[];
  readonly units?: string;
  readonly rotate?: number;
}

export interface CompositeProps {
  readonly outputResolution: string;
  readonly customResolution: readonly number[];
  readonly fitMode: string;
  readonly place: readonly number[];
  readonly placeScale: number;
  readonly blendMode: string;
  readonly opacity: number;
}

export interface LevelsProps {
  readonly channel: string;
  readonly inBlack: number;
  readonly inWhite: number;
  readonly gamma: number;
  readonly outBlack: number;
  readonly outWhite: number;
}

export interface CurvesProps {
  readonly master: unknown;
  readonly red: unknown;
  readonly green: unknown;
  readonly blue: unknown;
}

export interface StackProps {
  readonly mode: string;
  readonly opacity: number;
  readonly width: number;
  readonly height: number;
  readonly fitMode: FitMode;
  readonly background: readonly number[];
  readonly step: readonly number[];
}

/** Layers folded in one at a time, so 300 inputs hold two images, not 300. */
export interface StackKernel {
  add(layer: ImagePixels): Promise<void>;
  result(): Promise<ImagePixels | null>;
}

export interface PixelKernels {
  /** Which implementation answered: `js`, `libvips`, `wasm-vips`. For traces and tests. */
  readonly backend: string;
  /** To a size: bilinear, area-averaged when shrinking to half or less on both axes. */
  resample(source: ImagePixels, width: number, height: number): Promise<ImagePixels>;
  /** To a frame: `fill` crops, `fit` letterboxes, `stretch` distorts, `native` centres at 1:1. */
  fit(source: ImagePixels, width: number, height: number, mode: FitMode): Promise<ImagePixels>;
  transform(source: ImagePixels, props: TransformProps): Promise<ImagePixels>;
  crop(source: ImagePixels, props: CropProps): Promise<ImagePixels>;
  blur(source: ImagePixels, props: BlurProps): Promise<ImagePixels>;
  /** Layer over base, with the Composite node's sizing, placement, blend and optional mask. */
  composite(base: ImagePixels, layer: ImagePixels, mask: ImagePixels | null, props: CompositeProps): Promise<ImagePixels>;
  stack(props: StackProps): StackKernel;
  levels(source: ImagePixels, props: LevelsProps): Promise<ImagePixels>;
  curves(source: ImagePixels, props: CurvesProps): Promise<ImagePixels>;
  invert(source: ImagePixels, props: { readonly channels: string }): Promise<ImagePixels>;
  feather(source: ImagePixels, props: { readonly radius: number; readonly target: string }): Promise<ImagePixels>;
  /** Lossless PNG bytes for pixels, on the host's fast encoder; absent where the canvas's own encoder is all there is. */
  encodePng?(pixels: ImagePixels): Promise<Uint8Array>;
}

/** What a host may supply: any subset; the JS kernels answer for the rest. */
export type KernelOverrides = Partial<Omit<PixelKernels, "backend">> & { readonly backend: string };
