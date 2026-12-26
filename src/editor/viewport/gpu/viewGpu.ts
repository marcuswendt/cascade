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
import { packFaces } from './packFaces';
import { type LineStyle, packLines } from './packLines';
import { createViewRenderer, type ViewLayer } from './viewRenderer';

interface ViewScene {
  /** Its resolution is the size of the picture. */
  readonly camera: Camera;
  readonly grid?: Geometry;
  readonly layers: readonly Geometry[];
  readonly style: LineStyle;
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
  const tooLarge = new WeakSet<Geometry>();
  const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
  let gone = false;

  function drop(geometry: Geometry): void {
    const layer = kept.get(geometry);
    layer?.faces?.destroy();
    layer?.lines?.destroy();
    kept.delete(geometry);
  }
  const dropAll = () => [...kept.keys()].forEach(drop);

  function fail(error: unknown): void {
    giveUp(error);
    if (!gone) redraw();
  }
  void device.lost.then(({ message }) => fail(message || 'the graphics device was lost.'));

  const fits = (pack: object | undefined) =>
    !pack || Object.values(pack).every((part) => !ArrayBuffer.isView(part) || part.byteLength <= limit);

  return {
    draw({ camera, grid, layers, style, version }) {
      const shaded = (geometry: Geometry) => (geometry.point.P?.size ?? 0) > 2 && surfaceFaces(geometry);
      if (failed || layers.some((geometry) => geometry.packed || tooLarge.has(geometry)) || !layers.some(shaded)) {
        dropAll();
        return false;
      }
      const shown = grid ? [grid, ...layers] : layers;
      for (const [geometry, layer] of kept)
        if (!shown.includes(geometry) || (geometry !== grid && layer.version !== version)) drop(geometry);

      // Packed before anything is uploaded: what is wrong with a geometry is thrown here, and is no fault of the card.
      const styled = JSON.stringify(style);
      const fresh = [];
      for (const geometry of new Set(shown)) {
        const layer = kept.get(geometry);
        if (layer?.style === styled) continue;
        const faces = layer ? undefined : packFaces(geometry);
        const lines = packLines(geometry, style);
        if (!fits(faces) || !fits(lines)) {
          tooLarge.add(geometry);
          dropAll();
          return false;
        }
        fresh.push({ geometry, faces, lines });
      }

      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');
      try {
        for (const { geometry, faces, lines } of fresh) {
          const before = kept.get(geometry);
          before?.lines?.destroy();
          kept.set(geometry, {
            faces: before ? before.faces : faces && renderer.uploadFaces(faces),
            lines: lines && renderer.uploadLines(lines),
            version,
            style: styled,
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
