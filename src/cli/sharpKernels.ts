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

/** The output window of vips_affine: the bounding box of the transformed frame, origin at its floored corner. */
function affineWindow(matrix: readonly number[], width: number, height: number): { left: number; top: number } {
  const xs = [0, matrix[0]! * width, matrix[1]! * height, matrix[0]! * width + matrix[1]! * height];
  const ys = [0, matrix[2]! * width, matrix[3]! * height, matrix[2]! * width + matrix[3]! * height];
  return { left: Math.floor(Math.min(...xs)), top: Math.floor(Math.min(...ys)) };
}

export function createSharpKernels(load: () => Promise<Sharp>): KernelOverrides {
  /** sharp when it loads; null (so the JS kernel answers) when its binary is not there. */
  const sharpOrNull = () => load().catch(() => null);
  const input = (sharp: Sharp, pixels: ImagePixels) => sharp(buffer(pixels), rawOf(pixels));

  async function resample(source: ImagePixels, width: number, height: number): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    if (!sharp) return jsKernels.resample(source, width, height);
    const shrinking = source.width / width >= 2 && source.height / height >= 2;
    return pixelsOf(input(sharp, source).resize(width, height, { fit: 'fill', kernel: shrinking ? 'lanczos3' : 'linear' }));
  }

  async function transform(source: ImagePixels, props: Parameters<typeof jsKernels.transform>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    if (!sharp || props.wrap !== 'transparent' || (props.filter !== 'bilinear' && props.filter !== 'nearest')) return jsKernels.transform(source, props);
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
    const window = affineWindow(matrix, width, height);
    const odx = px + tx - (matrix[0] * px + matrix[1] * py) + window.left;
    const ody = py + ty - (matrix[2] * px + matrix[3] * py) + window.top;
    const moved = await pixelsOf(input(sharp, source).affine([...matrix], { background: [0, 0, 0, 0], interpolator: props.filter, odx, ody }));
    if (moved.width === width && moved.height === height) return moved;
    // The result is the transformed frame's bounding box; the node's output is the source's own size.
    const data = new Uint8ClampedArray(width * height * 4);
    const copy = Math.min(width, moved.width) * 4;
    for (let y = 0; y < Math.min(height, moved.height); y++) data.set(moved.data.subarray(y * moved.width * 4, y * moved.width * 4 + copy), y * width * 4);
    return { width, height, data };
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
    if (!sharp || !mode || mask || !fits) return jsKernels.composite(base, layer, mask, props);
    const { width, height } = resolveOutputSize(props.outputResolution as ResolutionMode, [base, layer] as never, props.customResolution as [number, number]);
    const fit = async (pixels: ImagePixels): Promise<ImagePixels> => (pixels.width === width && pixels.height === height ? pixels
      : pixelsOf(input(sharp, pixels).resize(width, height, { fit: props.fitMode === 'fill' ? 'cover' : 'fill', kernel: 'lanczos3' })));
    const [baseFitted, layerFitted] = await Promise.all([fit(base), fit(layer)]);
    const [placeX = 0, placeY = 0] = props.place;
    const placed = placeX !== 0 || placeY !== 0 || props.placeScale !== 1
      ? await transform(layerFitted, { translate: [placeX, placeY], rotation: 0, scale: [props.placeScale, props.placeScale], uniformScale: true, pivot: 'center', customPivot: [0.5, 0.5], filter: 'bilinear', wrap: 'transparent' })
      : layerFitted;
    // Opacity scales the layer's alpha, as the JS blend's coverage does.
    const top = input(sharp, placed);
    const withOpacity = props.opacity < 1 ? top.linear([1, 1, 1, Math.max(0, props.opacity)], [0, 0, 0, 0]) : top;
    const overlay = await withOpacity.raw().toBuffer();
    return pixelsOf(input(sharp, baseFitted).composite([{ input: overlay, raw: { width, height, channels: 4 }, blend: mode as never }]));
  }

  return { backend: 'libvips', resample, transform, blur, feather, composite };
}
