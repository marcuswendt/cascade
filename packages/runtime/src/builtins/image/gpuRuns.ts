import type { ImagePixels } from "@cascade/contracts";

import type { GpuRunMember, GpuRunRequest, GpuRuns } from "../../gpuRuns.js";
import { imageReference, readPixels, writePixels, type ImageNodeContext } from "./io.js";
import { kernelsOf } from "./kernels.js";
import type { BlurProps, CompositeProps, CurvesProps, LevelsProps } from "./kernelTypes.js";
import { curvesTables, invertTables, levelsTables, type ChannelTables } from "./kernelsU8.js";
import { shapeMaskPixels } from "./library.js";
import { planBlur } from "./vipsPlan.js";

/**
 * GPU run fusion, the image half: how a chain of `cascade.image.*` nodes cooks
 * as one run. The head's pixels and every layer's are read first (before any
 * device exists), the run goes to a `PixelBackend` as a list of operations, and
 * whatever the GPU cannot take falls back, step by step, to the host's own
 * kernels (`kernelsOf`): libvips stays the default and the reference.
 *
 * Eligible: Levels, Invert and Curves (a 4x256 byte lookup, the very tables the
 * u8 kernels use, so byte-exact), Blur (separable, libvips' integer taps) and
 * Composite over an opaque base at the same size (see `join`). Resize,
 * Transform and Crop are not fused in v1. A plain shape Mask feeding only a
 * Composite's layer is absorbed and drawn here with `shapeMaskPixels`, the
 * function its own cook uses, so its bytes are the same by construction.
 */

export type GpuRunOp =
  /** Per-channel lookup: 4 x 256 bytes, r, g, b then a. */
  | { readonly kind: "tables"; readonly tables: Uint8Array }
  /** Separable blur: integer `weights` (odd count, leftmost tap first, clamped edges) over `scale`; opaque input only. */
  | { readonly kind: "blur"; readonly weights: readonly number[]; readonly scale: number }
  /** `layer` (an index into the run's layers, same size) over an opaque base. */
  | { readonly kind: "composite"; readonly layer: number; readonly blend: string; readonly opacity: number };

/** What the GPU side must do: one upload of the head and each layer, the ops in order, one readback. */
export interface PixelBackend {
  /** Make the device ready; throws when there is none. */
  ensure(): Promise<void>;
  run(head: ImagePixels, layers: readonly ImagePixels[], ops: readonly GpuRunOp[]): Promise<ImagePixels>;
}

export interface GpuRunsOptions {
  /** Null (or an `ensure` that throws) means every step runs on the host's kernels. */
  readonly backend: PixelBackend | null;
  /** Node ids that must exist as outputs, so they are never fused. */
  readonly keep?: ReadonlySet<string>;
  /** Told why a step ran on the kernels instead of the GPU. */
  readonly onFallback?: (reason: string, nodeId: string) => void;
}

/** Blends the GPU does; each was checked against libvips (`tests/gpu-runs-native.test.ts`). */
export const GPU_BLENDS: ReadonlySet<string> = new Set([
  "normal", "multiply", "screen", "overlay", "hard-light", "darken", "lighten", "difference", "exclusion", "add", "linear-dodge",
]);

const MODULE = "cascade.image.";

/** round half to even, libvips' `rint`. */
function rint(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  return diff < 0.5 ? floor : diff > 0.5 ? floor + 1 : floor % 2 === 0 ? floor : floor + 1;
}

/** libvips `gaussblur(sigma)` with sharp's defaults (integer precision, min_ampl 0.2): the taps, left to right, and their sum. */
export function blurTaps(sigma: number): { readonly weights: readonly number[]; readonly scale: number } {
  const twoSigma2 = 2 * sigma * sigma;
  let x = 0;
  while (x < 100_000 && Math.exp(-(x * x) / twoSigma2) >= 0.2) x++;
  const half = Math.max(0, x - 1);
  const weights: number[] = [];
  for (let i = -half; i <= half; i++) weights.push(rint(20 * Math.exp(-(i * i) / twoSigma2)));
  return { weights, scale: weights.reduce((sum, w) => sum + w, 0) };
}

/** The tables of a node as one 4 x 256 byte block. */
export function packTables(tables: ChannelTables): Uint8Array {
  const out = new Uint8Array(1024);
  for (let c = 0; c < 4; c++) {
    const table = tables[c];
    for (let v = 0; v < 256; v++) out[c * 256 + v] = table ? table[v]! : v;
  }
  return out;
}

const SLICE_PIXELS = 4_000_000;

// The runtime package compiles without DOM or Node typings; timers exist on every host that runs it.
declare function setTimeout(handler: () => void, ms: number): unknown;

/** Whether every alpha byte is 255, scanned in slices under ~4M pixels with a yield between them so the event loop breathes. */
export async function opaqueSliced(pixels: ImagePixels): Promise<boolean> {
  const { data } = pixels;
  for (let start = 0; start < data.length; start += SLICE_PIXELS * 4) {
    const end = Math.min(data.length, start + SLICE_PIXELS * 4);
    for (let i = start + 3; i < end; i += 4) if (data[i] !== 255) return false;
    if (end < data.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return true;
}

const props = <T>(member: GpuRunMember) => member.props as unknown as T;

/** Fixed-size composite checks that do not need pixels. */
function compositeJoins(p: Readonly<Record<string, unknown>>, wired: ReadonlySet<string>): boolean {
  const place = (p.place as readonly number[] | undefined) ?? [0, 0];
  return wired.has("image2") && !wired.has("mask")
    && (p.fitMode === "fill" || p.fitMode === "stretch")
    && (place[0] ?? 0) === 0 && (place[1] ?? 0) === 0 && p.placeScale === 1
    && typeof p.blendMode === "string" && GPU_BLENDS.has(p.blendMode);
}

type MaskProps = Parameters<typeof shapeMaskPixels>[0];

/** A Mask with no image wired that `shapeMaskPixels` draws: rect or ellipse, no feather, a whole-pixel size. */
function drawableMask(p: Readonly<Record<string, unknown>>): boolean {
  const size = p.size as readonly number[] | undefined, shape = p.shape as readonly number[] | undefined;
  return (p.mode === "rect" || p.mode === "ellipse") && !((p.feather as number) > 0)
    && Array.isArray(shape) && shape.length === 4 && shape.every((v) => typeof v === "number")
    && Array.isArray(size) && size.length === 2 && size.every((v) => Number.isInteger(v) && v > 0);
}

export function createGpuRuns(options: GpuRunsOptions): GpuRuns {
  const { backend, onFallback } = options;
  const keep = options.keep ?? new Set<string>();
  let backendReady: Promise<boolean> | undefined;
  const ready = (nodeId: string): Promise<boolean> => {
    if (!backend) return Promise.resolve(false);
    backendReady ??= backend.ensure().then(() => true, (error: unknown) => {
      onFallback?.(`no GPU device: ${error instanceof Error ? error.message : String(error)}`, nodeId);
      return false;
    });
    return backendReady;
  };

  return {
    keep,
    join(moduleId, p, wired) {
      if (!moduleId.startsWith(MODULE)) return undefined;
      switch (moduleId.slice(MODULE.length)) {
        case "Levels": case "Invert": case "Curves": return "image";
        case "Blur": return planBlur(p as unknown as BlurProps) === null ? undefined : "image";
        case "Composite": return compositeJoins(p, wired) ? "image1" : undefined;
        default: return undefined;
      }
    },
    drawsLayer(moduleId, p, member, input) {
      return moduleId === `${MODULE}Mask` && member === `${MODULE}Composite` && input === "image2" && drawableMask(p);
    },
    async cook(request: GpuRunRequest): Promise<void> {
      const context = request.context as unknown as ImageNodeContext;
      const assets = context.capabilities.assets;
      if (!assets) throw new Error(`${context.nodeId}: this host gives cascade.image nodes no assets capability`);
      const kernels = kernelsOf(assets);
      const [first] = request.members;
      if (!first) return;
      // Everything that is read is read now, before any device exists.
      const headRef = imageReference(request.input(first.nodeId, first.chainInput));
      if (!headRef) return;
      let current = await readPixels(context, headRef);
      const layers = new Map<string, ImagePixels>();
      for (const member of request.members) {
        if (member.moduleId !== `${MODULE}Composite`) continue;
        const drawn = member.drawn?.image2;
        // An absorbed shape Mask: the very bytes its own cook would have written (`executeMask`), drawn here.
        const mask = drawn && shapeMaskPixels(drawn.props as MaskProps);
        if (mask) {
          layers.set(member.nodeId, mask);
          continue;
        }
        const ref = imageReference(request.input(member.nodeId, "image2"));
        if (!ref) return;
        layers.set(member.nodeId, await readPixels(context, ref));
      }

      /** Whether `current` is opaque: alpha survives every GPU op but an alpha Invert, so it is scanned once and again only after a kernel step. */
      let opaque: boolean | null = null;
      const isOpaque = async (): Promise<boolean> => (opaque ??= await opaqueSliced(current));
      let pending: { member: GpuRunMember; op: GpuRunOp; layer?: ImagePixels }[] = [];

      const onKernels = async (member: GpuRunMember, pixels: ImagePixels, layer?: ImagePixels): Promise<ImagePixels> => {
        switch (member.moduleId.slice(MODULE.length)) {
          case "Levels": return kernels.levels(pixels, props<LevelsProps>(member));
          case "Curves": return kernels.curves(pixels, props<CurvesProps>(member));
          case "Invert": return kernels.invert(pixels, props<{ channels: string }>(member));
          case "Blur": return kernels.blur(pixels, props<BlurProps>(member));
          case "Composite": return kernels.composite(pixels, layer!, null, props<CompositeProps>(member));
          default: throw new Error(`${member.moduleId} is not a fused image node`);
        }
      };
      const flush = async (): Promise<void> => {
        const steps = pending;
        pending = [];
        if (!steps.length) return;
        if (await ready(steps[0]!.member.nodeId)) {
          try {
            const used: ImagePixels[] = [];
            const ops = steps.map(({ op, layer }) => {
              if (op.kind !== "composite") return op;
              used.push(layer!);
              return { ...op, layer: used.length - 1 };
            });
            current = await backend!.run(current, used, ops);
            return;
          } catch (error) {
            onFallback?.(`the GPU run failed: ${error instanceof Error ? error.message : String(error)}`, steps[0]!.member.nodeId);
          }
        }
        for (const { member, layer } of steps) current = await onKernels(member, current, layer);
      };

      for (const member of request.members) {
        const kind = member.moduleId.slice(MODULE.length);
        const layer = layers.get(member.nodeId);
        let op: GpuRunOp | null = null;
        let why = "";
        if (kind === "Levels") op = { kind: "tables", tables: packTables(levelsTables(props<LevelsProps>(member))) };
        else if (kind === "Curves") op = { kind: "tables", tables: packTables(curvesTables(props<CurvesProps>(member))) };
        else if (kind === "Invert") {
          const tables = invertTables(props<{ channels: string }>(member));
          op = { kind: "tables", tables: packTables(tables) };
          if (tables[3]) opaque = false;
        } else if (kind === "Blur") {
          const sigma = planBlur(props<BlurProps>(member));
          if (sigma === null) why = "blur has no libvips sigma";
          else if (!(await isOpaque())) why = "blur would see non-opaque alpha";
          else op = { kind: "blur", ...blurTaps(sigma) };
        } else if (kind === "Composite") {
          const p = props<CompositeProps>(member);
          const custom = p.outputResolution === "custom" && (p.customResolution[0] !== current.width || p.customResolution[1] !== current.height);
          if (!layer || layer.width !== current.width || layer.height !== current.height || custom) why = "the layer differs in size";
          else if (!(await isOpaque())) why = "composite would see a base with non-opaque alpha";
          else op = { kind: "composite", layer: -1, blend: p.blendMode, opacity: p.opacity };
        }
        if (op) {
          pending.push({ member, op, ...(layer ? { layer } : {}) });
          continue;
        }
        if (why) onFallback?.(why, member.nodeId);
        await flush();
        current = await onKernels(member, current, layer);
        opaque = null;
      }
      await flush();
      request.set(await writePixels(context, current));
    },
  };
}
