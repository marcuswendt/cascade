/**
 * What the 3D view loads to draw on the graphics card: the device it shares
 * with the image nodes, a renderer, and the buffers of the scene last shown.
 *
 * Whatever goes wrong with the card, the view draws in software until a reload,
 * with one warning. `?gpuView=0`, or `cascade-gpu-view` set to `0` in the
 * browser's local storage, keeps it there.
 */
import type { Camera, Geometry } from '@cascade/contracts';
import { surfaceFaces } from '@cascade/runtime/shade';
import { studioCapabilities } from '@/nodes/definition/projectDefinition';
import type { GpuHost } from '../../../../packages/runtime/src/gpu.js';
import { isSolid, packCopies, packShape, type ShapeFacts, type ShapePack } from './packCopies';
import { packFaces } from './packFaces';
import { type LineStyle, packLines } from './packLines';
import { createViewRenderer, type ShapeMesh, type ViewLayer } from './viewRenderer';

interface ViewScene {
  /** Its resolution is the size of the picture. */
  readonly camera: Camera;
  readonly grid?: Geometry;
  readonly layers: readonly Geometry[];
  readonly style: LineStyle;
  /** Packed copies are drawn as the dots of their points. */
  readonly dots?: boolean;
  /** Advances with every cook: a node may have changed a geometry in place. */
  readonly version: number;
}

export interface ViewGpu {
  /** False where the scene is software's to draw; nothing of it is then kept on the card. */
  draw(scene: ViewScene): boolean;
  destroy(): void;
}

interface Kept extends ViewLayer {
  readonly version: number;
  readonly style: string;
  readonly dots: boolean;
}

interface KeptShape extends ShapeMesh {
  readonly version: number;
  readonly style: string;
  readonly facts: ShapeFacts;
}

/** Whether software would shade any of it. */
function shaded(geometry: Geometry): boolean {
  if ((geometry.point.P?.size ?? 0) > 2 && surfaceFaces(geometry)) return true;
  return !!geometry.packed && isSolid(geometry) && geometry.packed.shapes.some((shape) => surfaceFaces(shape));
}

let failed = false;

function wanted(): boolean {
  try {
    return (new URLSearchParams(location.search).get('gpuView') ?? localStorage.getItem('cascade-gpu-view')) !== '0';
  } catch {
    return true; // storage the browser refuses
  }
}

function giveUp(error: unknown): void {
  if (!failed) console.warn(`[3D view] Drawing in software until a reload: ${error instanceof Error ? error.message : String(error)}`);
  failed = true;
}

/** Undefined where the card cannot be used. `redraw` is called when that turns out later. */
export async function createViewGpu(canvas: HTMLCanvasElement, redraw: () => void): Promise<ViewGpu | undefined> {
  if (failed || !wanted()) return undefined;
  try {
    const host = studioCapabilities.gpu as GpuHost | undefined;
    if (!host) throw new Error('this browser has no WebGPU.');
    await host.ensure();
    const { device } = host;
    const format = navigator.gpu.getPreferredCanvasFormat();
    const renderer = await createViewRenderer(device, format);
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('the canvas gives no WebGPU context.');
    context.configure({ device, format, alphaMode: 'premultiplied' });
    return viewOf(canvas, context, device, renderer, redraw);
  } catch (error) {
    giveUp(error);
    return undefined;
  }
}

function viewOf(
  canvas: HTMLCanvasElement,
  context: GPUCanvasContext,
  device: GPUDevice,
  renderer: Awaited<ReturnType<typeof createViewRenderer>>,
  redraw: () => void,
): ViewGpu {
  const kept = new Map<Geometry, Kept>();
  /** The shapes of packed copies, one for all that use it: those drawn flat, and those drawn solid. */
  const shapes = [new Map<Geometry, KeptShape>(), new Map<Geometry, KeptShape>()] as const;
  const tooLarge = new WeakSet<Geometry>();
  const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
  let gone = false;

  function drop(geometry: Geometry): void {
    const layer = kept.get(geometry);
    layer?.copies?.destroy();
    layer?.faces?.destroy();
    layer?.lines?.destroy();
    kept.delete(geometry);
  }
  /** After the copies of them. */
  function dropShapes(unless: (shape: Geometry, kept: KeptShape, solid: number) => boolean): void {
    shapes.forEach((held, solid) => {
      for (const [shape, mesh] of held) {
        if (unless(shape, mesh, solid)) continue;
        mesh.faces?.destroy();
        mesh.lines?.destroy();
        held.delete(shape);
      }
    });
  }
  function dropAll(): void {
    [...kept.keys()].forEach(drop);
    dropShapes(() => false);
  }

  function fail(error: unknown): void {
    giveUp(error);
    if (!gone) redraw();
  }
  void device.lost.then(({ message }) => fail(message || 'the graphics device was lost.'));

  const fits = (pack: object | undefined) =>
    !pack || Object.values(pack).every((part) => !ArrayBuffer.isView(part) || part.byteLength <= limit);

  return {
    draw({ camera, grid, layers, style, dots = false, version }) {
      if (failed || layers.some((geometry) => tooLarge.has(geometry)) || !layers.some(shaded)) {
        dropAll();
        return false;
      }
      const shown = grid ? [grid, ...layers] : layers;
      const styled = JSON.stringify(style);
      const asDots = (geometry: Geometry) => dots && !!geometry.packed;
      for (const [geometry, layer] of kept) {
        const stale = geometry !== grid && (layer.version !== version || layer.dots !== asDots(geometry));
        // Copies hold the widths of the style, and their shapes' lines, so they are made again whole.
        if (stale || !shown.includes(geometry) || (layer.copies && layer.style !== styled)) drop(geometry);
      }
      const used = shapes.map(() => new Set<Geometry>());
      if (!dots) for (const geometry of layers) geometry.packed?.shapes.forEach((shape) => used[Number(isSolid(geometry))]!.add(shape));
      dropShapes((shape, mesh, solid) => used[solid]!.has(shape) && mesh.version === version && mesh.style === styled);

      // Packed before anything is uploaded: what is wrong with a geometry is thrown here, and is no fault of the card.
      const fresh = [];
      const freshShapes = shapes.map(() => new Map<Geometry, ShapePack>());
      for (const geometry of new Set(shown)) {
        const layer = kept.get(geometry);
        if (layer?.style === styled) continue;
        const solid = Number(isSolid(geometry));
        const facts = (dots ? undefined : geometry.packed?.shapes)?.map((shape) => {
          const known = shapes[solid]!.get(shape) ?? freshShapes[solid]!.get(shape);
          if (known) return known.facts;
          const pack = packShape(shape, solid === 1, style);
          freshShapes[solid]!.set(shape, pack);
          return pack.facts;
        });
        const copies = facts && packCopies(geometry, facts, style);
        const rest = copies ? copies.rest : geometry;
        const faces = layer || !rest ? undefined : packFaces(rest);
        const lines = rest && packLines(rest, style);
        const shapePacks = geometry.packed?.shapes.flatMap((shape) => freshShapes[solid]!.get(shape) ?? []) ?? [];
        // The card counts the segments of all copies of a shape in 32 bits.
        const countable = !copies || copies.groups.every(({ shape, count }) => facts[shape]!.segments * count < 2 ** 32);
        if (!countable || ![faces, lines, copies, ...shapePacks.flatMap((pack) => [pack.faces, pack.lines])].every(fits)) {
          tooLarge.add(geometry);
          dropAll();
          return false;
        }
        fresh.push({ geometry, faces, lines, copies, solid });
      }

      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');
      try {
        freshShapes.forEach((packs, solid) => {
          for (const [shape, { faces, lines, facts }] of packs)
            shapes[solid]!.set(shape, { faces: faces && renderer.uploadFaces(faces), lines: lines && renderer.uploadLines(lines), facts, version, style: styled });
        });
        for (const { geometry, faces, lines, copies, solid } of fresh) {
          const before = kept.get(geometry);
          before?.lines?.destroy();
          kept.set(geometry, {
            faces: before ? before.faces : faces && renderer.uploadFaces(faces),
            lines: lines && renderer.uploadLines(lines),
            copies: copies && renderer.uploadCopies(copies, geometry.packed!.shapes.map((shape) => shapes[solid]!.get(shape)!)),
            version,
            style: styled,
            dots: asDots(geometry),
          });
        }
        const [width, height] = camera.resolution;
        // Setting either clears the canvas, even to the same number.
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        renderer.draw(camera, shown.map((geometry) => kept.get(geometry)!), context.getCurrentTexture());
        return true;
      } catch (error) {
        fail(error);
        dropAll();
        return false;
      } finally {
        // A lost device rejects these, and says so itself.
        for (let scope = 0; scope < 2; scope += 1) device.popErrorScope().then((error) => error && fail(error.message), () => {});
      }
    },

    destroy() {
      gone = true;
      dropAll();
      renderer.destroy();
      context.unconfigure();
    },
  };
}
