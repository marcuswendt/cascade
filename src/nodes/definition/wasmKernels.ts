import type VipsFactory from 'wasm-vips';
import type { ImagePixels } from '../../../packages/contracts/src/index.js';
import { jsKernels } from '../../../packages/runtime/src/builtins/image/kernelsJs.js';
import type { KernelOverrides } from '../../../packages/runtime/src/builtins/image/kernelTypes.js';
import { frame, opaque, planBlur, planComposite, planFeather, planResample, planTransform } from '../../../packages/runtime/src/builtins/image/vipsPlan.js';

/**
 * The browser's pixel kernels on libvips compiled to WebAssembly (wasm-vips):
 * Resize, Transform, Blur, Feather and Composite, with the same calibration as
 * the headless host's sharp kernels (`src/cli/sharpKernels.ts`; the decisions
 * and the geometry are `vipsPlan.ts`). `load` is a lazy dynamic import, so the
 * 5 MB module costs nothing until a kernel runs; when it cannot load (no
 * WebAssembly, offline, blocked) every call is answered by the JS kernels, so
 * a graph only gets slower. `tests/wasm-kernels.test.ts` states the tolerances.
 */
export type Vips = Awaited<ReturnType<typeof VipsFactory>>;
type Image = InstanceType<Vips['Image']>;

export function createWasmKernels(load: () => Promise<Vips>): KernelOverrides {
  /** The module, or null (so the JS kernel answers) when it does not load; asked once. */
  let loading: Promise<Vips | null> | undefined;
  const vipsOrNull = () => (loading ??= load().catch(() => null));

  let interpolator: ReturnType<Vips['Interpolate']['newFromName']> | undefined;
  const bilinear = (vips: Vips) => (interpolator ??= vips.Interpolate.newFromName('bilinear'));

  /** Run `work` with a tracker that frees every libvips image it made (wasm memory is not garbage collected). */
  async function scoped<T>(work: (vips: Vips, keep: <I extends Image>(image: I) => I) => T): Promise<T | null> {
    const vips = await vipsOrNull();
    if (!vips) return null;
    // A set: a helper's result is often kept again by its caller, and the browser build throws on a second delete().
    // A set: a helper's result is often kept again by its caller, and the browser build throws on a second delete().
    const made = new Set<Image>();
    try {
      return work(vips, (image) => { made.add(image); return image; });
    } finally {
      for (const image of made) image.delete();
    }
  }

  /** 8-bit RGBA in; sRGB is set because the blend modes need an interpretation. */
  const imageOf = (vips: Vips, keep: <I extends Image>(image: I) => I, pixels: ImagePixels): Image =>
    keep(keep(vips.Image.newFromMemory(new Uint8Array(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength), pixels.width, pixels.height, 4, vips.BandFormat.uchar)).copy({ interpretation: 'srgb' }));

  /** 8-bit RGBA out, whatever the band count. */
  function pixelsOf(keep: <I extends Image>(image: I) => I, image: Image): ImagePixels {
    const rgba = image.bands === 3 ? keep(image.bandjoin(255)) : image;
    const bytes = keep(rgba.cast('uchar')).writeToMemory();
    return { width: rgba.width, height: rgba.height, data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice() };
  }

  /** libvips resamples straight-alpha pixels premultiplied, or a transparent edge bleeds its colour in (sharp does the same). */
  const withAlpha = (pixels: ImagePixels, keep: <I extends Image>(image: I) => I, image: Image, apply: (image: Image) => Image): Image =>
    (opaque(pixels) ? apply(image) : keep(keep(apply(keep(image.premultiply()))).unpremultiply()));

  async function resample(source: ImagePixels, width: number, height: number): Promise<ImagePixels> {
    const plan = planResample(source, width, height);
    const result = await scoped((vips, keep) => {
      const image = imageOf(vips, keep, source);
      if (plan.shrinking) {
        const out = withAlpha(source, keep, image, (im) => keep(im.resize(width / source.width, { vscale: height / source.height, kernel: 'cubic' })));
        return out.width === width && out.height === height ? pixelsOf(keep, out) : frame(pixelsOf(keep, out), width, height);
      }
      const padded = plan.upscaling ? keep(image.embed(0, 0, source.width + 2, source.height + 2, { extend: 'copy' })) : image;
      const out = withAlpha(source, keep, padded, (im) => keep(im.affine([...plan.matrix], { interpolate: bilinear(vips), background: [0, 0, 0, 0] })));
      return frame(pixelsOf(keep, out), width, height);
    });
    return result ?? jsKernels.resample(source, width, height);
  }

  async function transform(source: ImagePixels, props: Parameters<typeof jsKernels.transform>[1]): Promise<ImagePixels> {
    const { width, height } = source;
    const plan = planTransform(width, height, props);
    const result = plan && await scoped((vips, keep) => {
      const image = imageOf(vips, keep, source);
      const padded = plan.padRight || plan.padBottom ? keep(image.embed(0, 0, width + plan.padRight, height + plan.padBottom, { extend: 'background', background: [0, 0, 0, 0] })) : image;
      const { odx, ody } = plan.origin(padded.width, padded.height);
      const out = withAlpha(source, keep, padded, (im) => keep(im.affine([...plan.matrix], { interpolate: bilinear(vips), background: [0, 0, 0, 0], odx, ody })));
      return frame(pixelsOf(keep, out), width, height);
    });
    return result ?? jsKernels.transform(source, props);
  }

  async function blur(source: ImagePixels, props: Parameters<typeof jsKernels.blur>[1]): Promise<ImagePixels> {
    const sigma = planBlur(props);
    const result = sigma !== null && await scoped((vips, keep) => pixelsOf(keep, keep(imageOf(vips, keep, source).gaussblur(sigma))));
    return result || jsKernels.blur(source, props);
  }

  async function feather(source: ImagePixels, props: Parameters<typeof jsKernels.feather>[1]): Promise<ImagePixels> {
    const sigma = planFeather(props);
    const result = sigma !== null && await scoped((vips, keep) => {
      const image = imageOf(vips, keep, source);
      if (props.target !== 'alpha') return pixelsOf(keep, keep(image.gaussblur(sigma)));
      const alpha = keep(keep(image.extractBand(3)).gaussblur(sigma));
      const plane = keep(alpha.cast('uchar')).writeToMemory();
      const data = new Uint8ClampedArray(source.data);
      for (let i = 0; i < plane.length; i++) data[i * 4 + 3] = plane[i]!;
      return { width: source.width, height: source.height, data };
    });
    return result || jsKernels.feather(source, props);
  }

  async function composite(base: ImagePixels, layer: ImagePixels, mask: ImagePixels | null, props: Parameters<typeof jsKernels.composite>[3]): Promise<ImagePixels> {
    const plan = planComposite(base, layer, mask, props);
    if (!plan) return jsKernels.composite(base, layer, mask, props);
    const { width, height, mode } = plan;
    // Both inputs fitted to the output frame with Lanczos: fill covers (and crops from the centre), stretch distorts.
    const fit = async (pixels: ImagePixels): Promise<ImagePixels | null> => {
      if (pixels.width === width && pixels.height === height) return pixels;
      return scoped((vips, keep) => {
        const image = imageOf(vips, keep, pixels);
        const sx = width / pixels.width;
        const sy = height / pixels.height;
        const scale = plan.cover ? Math.max(sx, sy) : 0;
        const resized = withAlpha(pixels, keep, image, (im) => keep(plan.cover ? im.resize(scale, { kernel: 'lanczos3' }) : im.resize(sx, { vscale: sy, kernel: 'lanczos3' })));
        if (resized.width === width && resized.height === height) return pixelsOf(keep, resized);
        if (!plan.cover) return frame(pixelsOf(keep, resized), width, height);
        const left = Math.max(0, Math.round((resized.width - width) / 2));
        const top = Math.max(0, Math.round((resized.height - height) / 2));
        return pixelsOf(keep, keep(resized.crop(left, top, Math.min(width, resized.width - left), Math.min(height, resized.height - top))));
      });
    };
    const [baseFitted, layerFitted] = await Promise.all([fit(base), fit(layer)]);
    if (!baseFitted || !layerFitted) return jsKernels.composite(base, layer, mask, props);
    const placed = plan.placement ? await transform(layerFitted, plan.placement) : layerFitted;
    const result = await scoped((vips, keep) => {
      const baseImage = imageOf(vips, keep, baseFitted);
      const layerImage = imageOf(vips, keep, placed);
      const srgb = (image: Image) => keep(image.copy({ interpretation: 'srgb' }));
      const over = (top: Image, blend: string) => keep(baseImage.composite2(srgb(top), blend as never));
      if (props.opacity >= 1 && opaque(placed)) return pixelsOf(keep, over(layerImage, mode));
      // As in the sharp kernels: blend the layer at full coverage (libvips would blend it premultiplied, squaring partial coverage),
      // then lay that over the base with the layer's alpha times opacity, as the JS blend does.
      const colour = keep(layerImage.extractBand(0, { n: 3 }));
      const solidRgb = mode === 'over' ? colour : keep(over(srgb(keep(colour.bandjoin(255))), mode).extractBand(0, { n: 3 }));
      const alpha = keep(layerImage.extractBand(3));
      const coverage = props.opacity >= 1 ? alpha : keep(keep(alpha.linear(Math.max(0, props.opacity), 0)).cast('uchar'));
      return pixelsOf(keep, over(keep(solidRgb.bandjoin(coverage)), 'over'));
    });
    return result ?? jsKernels.composite(base, layer, mask, props);
  }

  return { backend: 'wasm-vips', resample, transform, blur, feather, composite };
}
