/**
 * The headless host's pixel kernels on libvips (through sharp): Resize,
 * Transform, Blur, Feather and Composite (normal and the common blends) in
 * native code, on 8-bit pixels, across all cores and off the main thread.
 * The pixels differ from the JS reference kernels by the resampling filter,
 * the blend arithmetic and the edge handling; `tests/sharp-kernels.test.ts`
 * states the tolerance per node. Anything libvips cannot do the same way
 * (wrapped edges, wrap modes other than transparent, masks, exotic blends,
 * fit and native placement, tiny blur radii) goes to the JS kernels. The
 * decisions and the geometry are `vipsPlan.ts`, shared with the browser's
 * wasm-vips backend.
 */
import type { ImagePixels } from '../../packages/contracts/src/index.js';
import { jsKernels } from '../../packages/runtime/src/builtins/image/kernelsJs.js';
import type { KernelOverrides } from '../../packages/runtime/src/builtins/image/kernelTypes.js';
import { frame, opaque, planBlur, planComposite, planFeather, planResample, planTransform } from '../../packages/runtime/src/builtins/image/vipsPlan.js';

type Sharp = typeof import('sharp').default;

const buffer = (pixels: ImagePixels) => Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
const rawOf = (pixels: ImagePixels) => ({ raw: { width: pixels.width, height: pixels.height, channels: 4 as const }, limitInputPixels: false });

async function pixelsOf(image: import('sharp').Sharp): Promise<ImagePixels> {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
}

export function createSharpKernels(load: () => Promise<Sharp>): KernelOverrides {
  /** sharp when it loads; null (so the JS kernel answers) when its binary is not there. */
  const sharpOrNull = () => load().catch(() => null);
  const input = (sharp: Sharp, pixels: ImagePixels) => sharp(buffer(pixels), rawOf(pixels));

  async function resample(source: ImagePixels, width: number, height: number): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    if (!sharp) return jsKernels.resample(source, width, height);
    const plan = planResample(source, width, height);
    if (plan.shrinking) return pixelsOf(input(sharp, source).resize(width, height, { fit: 'fill', kernel: 'cubic' }));
    const image = plan.upscaling ? input(sharp, await pixelsOf(input(sharp, source).extend({ right: 2, bottom: 2, extendWith: 'copy' }))) : input(sharp, source);
    const moved = await pixelsOf(image.affine([...plan.matrix], { interpolator: 'bilinear', background: [0, 0, 0, 0] }));
    return frame(moved, width, height);
  }

  async function transform(source: ImagePixels, props: Parameters<typeof jsKernels.transform>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    const { width, height } = source;
    const plan = sharp ? planTransform(width, height, props) : null;
    if (!sharp || !plan) return jsKernels.transform(source, props);
    const from = plan.padRight || plan.padBottom
      ? await pixelsOf(input(sharp, source).extend({ right: plan.padRight, bottom: plan.padBottom, background: [0, 0, 0, 0] }))
      : source;
    const { odx, ody } = plan.origin(from.width, from.height);
    const moved = await pixelsOf(input(sharp, from).affine([...plan.matrix], { background: [0, 0, 0, 0], interpolator: 'bilinear', odx, ody }));
    return frame(moved, width, height);
  }

  async function blur(source: ImagePixels, props: Parameters<typeof jsKernels.blur>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    const sigma = planBlur(props);
    if (!sharp || sigma === null) return jsKernels.blur(source, props);
    return pixelsOf(input(sharp, source).blur(sigma));
  }

  async function feather(source: ImagePixels, props: Parameters<typeof jsKernels.feather>[1]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    const sigma = planFeather(props);
    if (!sharp || sigma === null) return jsKernels.feather(source, props);
    if (props.target !== 'alpha') return pixelsOf(input(sharp, source).blur(sigma));
    const alpha = await input(sharp, source).extractChannel(3).blur(sigma).raw().toBuffer();
    const data = new Uint8ClampedArray(source.data);
    for (let i = 0; i < alpha.length; i++) data[i * 4 + 3] = alpha[i]!;
    return { width: source.width, height: source.height, data };
  }

  async function composite(base: ImagePixels, layer: ImagePixels, mask: ImagePixels | null, props: Parameters<typeof jsKernels.composite>[3]): Promise<ImagePixels> {
    const sharp = await sharpOrNull();
    const plan = sharp ? planComposite(base, layer, mask, props) : null;
    if (!sharp || !plan) return jsKernels.composite(base, layer, mask, props);
    const { width, height, mode } = plan;
    const fit = async (pixels: ImagePixels): Promise<ImagePixels> => (pixels.width === width && pixels.height === height ? pixels
      : pixelsOf(input(sharp, pixels).resize(width, height, { fit: plan.cover ? 'cover' : 'fill', kernel: 'lanczos3' })));
    const [baseFitted, layerFitted] = await Promise.all([fit(base), fit(layer)]);
    const placed = plan.placement ? await transform(layerFitted, plan.placement) : layerFitted;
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

  /** Level 1, no adaptive filtering: a 3096x6894 ContactSheet takes about 0.15 s here against 1.3 s in Skia. Decoded pixels are identical; the file is larger. */
  async function encodePng(pixels: ImagePixels): Promise<Uint8Array> {
    const sharp = await load();
    return new Uint8Array(await input(sharp, pixels).png({ compressionLevel: 1, adaptiveFiltering: false }).toBuffer());
  }

  return { backend: 'libvips', resample, transform, blur, feather, composite, encodePng };
}
