/**
 * The headless host's pixel kernels on libvips (through sharp): Resize,
 * Transform, Blur, Feather and Composite (normal and the common blends) in
 * native code, on 8-bit pixels, across all cores and off the main thread.
 * The pixels differ from the JS reference kernels by the resampling filter,
 * the blend arithmetic and the edge handling; `tests/sharp-kernels.test.ts`
 * states the tolerance per node. Anything libvips cannot do the same way
 * (wrapped edges, wrap modes other than transparent, masks, exotic blends,
 * fit and native placement, tiny blur radii) goes to the JS kernels.
 */
import type { ImagePixels } from '../../packages/contracts/src/index.js';
import { jsKernels } from '../../packages/runtime/src/builtins/image/kernelsJs.js';
import type { KernelOverrides } from '../../packages/runtime/src/builtins/image/kernelTypes.js';
import { resolveOutputSize, type ResolutionMode } from '../../packages/runtime/src/builtins/image/planar.js';

type Sharp = typeof import('sharp').default;

/** Our blend names to libvips'; the rest stay on the JS kernel. */
const BLENDS: Record<string, string> = {
  normal: 'over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
  'color-dodge': 'colour-dodge', 'color-burn': 'colour-burn', 'hard-light': 'hard-light', 'soft-light': 'soft-light',
  difference: 'difference', exclusion: 'exclusion', add: 'add', 'linear-dodge': 'add',
};

const buffer = (pixels: ImagePixels) => Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
const rawOf = (pixels: ImagePixels) => ({ raw: { width: pixels.width, height: pixels.height, channels: 4 as const }, limitInputPixels: false });

async function pixelsOf(image: import('sharp').Sharp): Promise<ImagePixels> {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
}

const opaque = (pixels: ImagePixels): boolean => {
  const { data } = pixels;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  return true;
};

/** The top-left width x height of an image, transparent black where it is smaller (vips_affine returns the bounding box). */
function frame(moved: ImagePixels, width: number, height: number): ImagePixels {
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

export function createSharpKernels(load: () => Promise<Sharp>): KernelOverrides {
  /** sharp when it loads; null (so the JS kernel answers) when its binary is not there. */
  const sharpOrNull = () => load().catch(() => null);
  const input = (sharp: Sharp, pixels: ImagePixels) => sharp(buffer(pixels), rawOf(pixels));

  async function resample(source: ImagePixels, width: number, height: number): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    if (!sharp) return jsKernels.resample(source, width, height);
    const shrinking = source.width / width >= 2 && source.height / height >= 2;
    // The JS reference area-averages a shrink to half or less; Catmull-Rom is the libvips kernel nearest to that (scan-resize).
    if (shrinking) return pixelsOf(input(sharp, source).resize(width, height, { fit: 'fill', kernel: 'cubic' }));
    // Otherwise the JS reference point-samples bilinearly from the image corner (output x reads source x * W / w), unlike
    // resize(), which is centre-aligned; an affine scale has the same convention. Edge pixels are copied one step out so
    // the last row and column are not blended with the background, as the JS clamp does.
    const upscaling = width > source.width || height > source.height;
    const image = upscaling ? input(sharp, await pixelsOf(input(sharp, source).extend({ right: 2, bottom: 2, extendWith: 'copy' }))) : input(sharp, source);
    const moved = await pixelsOf(image.affine([width / source.width, 0, 0, height / source.height], { interpolator: 'bilinear', background: [0, 0, 0, 0] }));
    return frame(moved, width, height);
  }

  async function transform(source: ImagePixels, props: Parameters<typeof jsKernels.transform>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    // Nearest stays on the JS kernel: vips floors the sampled position where JS rounds it, and no window offset reconciles a rotation (scan-nearest).
    if (!sharp || props.wrap !== 'transparent' || props.filter !== 'bilinear') return jsKernels.transform(source, props);
    const { width, height } = source;
    const [tx = 0, ty = 0] = props.translate;
    const sx = props.scale[0] ?? 1;
    const sy = props.uniformScale ? sx : (props.scale[1] ?? 1);
    const angle = (props.rotation * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    // Destination = pivot + translate + R(angle) S (source - pivot); libvips takes the forward matrix.
    const matrix = [cos * sx, -sin * sy, sin * sx, cos * sy] as const;
    const [px, py] = props.pivot === 'custom' ? [props.customPivot[0]! * width, props.customPivot[1]! * height]
      : [props.pivot.includes('right') ? width : props.pivot.includes('left') ? 0 : width / 2, props.pivot.includes('bottom') ? height : props.pivot.includes('top') ? 0 : height / 2];
    // vips_affine returns the transformed frame's bounding box, anchored at the destination origin: a source that shrinks
    // or moves would be cut off. Pad it right and bottom with transparency until that box covers the whole output frame.
    const extentX = Math.abs(matrix[0]) * width + Math.abs(matrix[1]) * height;
    const extentY = Math.abs(matrix[2]) * width + Math.abs(matrix[3]) * height;
    const grow = Math.max(1, (width + 2) / Math.max(extentX, 1e-6), (height + 2) / Math.max(extentY, 1e-6));
    if (grow > 4) return jsKernels.transform(source, props);
    let from = source;
    if (grow > 1) {
      from = await pixelsOf(input(sharp, source).extend({ right: Math.ceil(width * grow) - width, bottom: Math.ceil(height * grow) - height, background: [0, 0, 0, 0] }));
    }
    const window = affineWindow(matrix, from.width, from.height);
    const odx = px + tx - (matrix[0] * px + matrix[1] * py) + window.left;
    const ody = py + ty - (matrix[2] * px + matrix[3] * py) + window.top;
    const moved = await pixelsOf(input(sharp, from).affine([...matrix], { background: [0, 0, 0, 0], interpolator: props.filter, odx, ody }));
    return frame(moved, width, height);
  }

  async function blur(source: ImagePixels, props: Parameters<typeof jsKernels.blur>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    // The box method is a three-pass Gaussian of sigma = radius; the gaussian method's sigma is radius / 3.
    const sigma = props.method === 'gaussian' ? props.radius / 3 : props.radius;
    if (!sharp || props.wrapEdges || props.radius <= 0 || sigma < 0.3) return jsKernels.blur(source, props);
    return pixelsOf(input(sharp, source).blur(sigma));
  }

  async function feather(source: ImagePixels, props: Parameters<typeof jsKernels.feather>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    const sigma = props.radius / 3;
    if (!sharp || props.radius <= 0 || sigma < 0.3) return jsKernels.feather(source, props);
    if (props.target !== 'alpha') return pixelsOf(input(sharp, source).blur(sigma));
    const alpha = await input(sharp, source).extractChannel(3).blur(sigma).raw().toBuffer();
    const data = new Uint8ClampedArray(source.data);
    for (let i = 0; i < alpha.length; i++) data[i * 4 + 3] = alpha[i]!;
    return { width: source.width, height: source.height, data };
  }

  async function composite(base: ImagePixels, layer: ImagePixels, mask: ImagePixels | null, props: Parameters<typeof jsKernels.composite>[3]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    const mode = BLENDS[props.blendMode];
    const fits = props.fitMode === 'fill' || props.fitMode === 'stretch';
    // A base with transparency blends differently in libvips (premultiplied); that stays on the JS kernel.
    if (!sharp || !mode || mask || !fits || !opaque(base)) return jsKernels.composite(base, layer, mask, props);
    const { width, height } = resolveOutputSize(props.outputResolution as ResolutionMode, [base, layer] as never, props.customResolution as [number, number]);
    const fit = async (pixels: ImagePixels): Promise<ImagePixels> => (pixels.width === width && pixels.height === height ? pixels
      : pixelsOf(input(sharp, pixels).resize(width, height, { fit: props.fitMode === 'fill' ? 'cover' : 'fill', kernel: 'lanczos3' })));
    const [baseFitted, layerFitted] = await Promise.all([fit(base), fit(layer)]);
    const [placeX = 0, placeY = 0] = props.place;
    const placed = placeX !== 0 || placeY !== 0 || props.placeScale !== 1
      ? await transform(layerFitted, { translate: [placeX, placeY], rotation: 0, scale: [props.placeScale, props.placeScale], uniformScale: true, pivot: 'center', customPivot: [0.5, 0.5], filter: 'bilinear', wrap: 'transparent' })
      : layerFitted;
    const raw = { width, height, channels: 4 as const };
    const over = (top: Buffer, blend: string) => input(sharp, baseFitted).composite([{ input: top, raw, blend: blend as never }]);
    if (props.opacity >= 1 && opaque(placed)) return pixelsOf(over(buffer(placed), mode));
    // libvips applies a non-normal blend to the premultiplied layer, so partial coverage lands squared. Blend the layer at full
    // coverage, then lay that result over the base with the layer's alpha times opacity, as the JS blend does.
    const layerColour = await input(sharp, placed).removeAlpha().ensureAlpha().raw().toBuffer();
    const solidBuffer = mode === 'over' ? await sharp(layerColour, { raw, limitInputPixels: false }).removeAlpha().raw().toBuffer()
      : await over(layerColour, mode).removeAlpha().raw().toBuffer();
    const solid = sharp(solidBuffer, { raw: { ...raw, channels: 3 }, limitInputPixels: false });
    // (extractChannel runs after linear in sharp's pipeline, so the alpha plane is taken out first.)
    const alpha = await input(sharp, placed).extractChannel(3).raw().toBuffer();
    const coverage = props.opacity >= 1 ? alpha : await sharp(alpha, { raw: { width, height, channels: 1 }, limitInputPixels: false }).linear(Math.max(0, props.opacity), 0).toColourspace('b-w').raw().toBuffer();
    const result = await solid.joinChannel(coverage, { raw: { width, height, channels: 1 } }).raw().toBuffer();
    return pixelsOf(over(result, 'over'));
  }

  return { backend: 'libvips', resample, transform, blur, feather, composite };
}
