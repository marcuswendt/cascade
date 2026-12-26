/** A scene as a canvas of the page, for the player and the exported editor. */
import { CAMERA_DEFAULTS, type Camera, type Scene } from '../../packages/contracts/src/index.js';
import { optionalGpu, type GpuHost } from '../../packages/runtime/src/gpu.js';
import { renderScene, type DrawingSurface } from '../../packages/runtime/src/geometry/render.js';
import { packedLayer, solidShader } from '../../packages/runtime/src/geometry/shade.js';
import { sceneBounds } from '../../packages/runtime/src/scene/index.js';

type Ink = readonly [number, number, number, number];

/** After a card fails, software draws this long before the card is asked again; twice as long each time. */
const FIRST_WAIT = 1_000;
const LONGEST_WAIT = 60_000;

/**
 * Draws scenes one at a time, in the order asked: shaded ones on the graphics
 * card where there is one, the rest and any the card refuses in software.
 * The host stays its owner's to dispose, after `idle()`.
 */
export class SceneCanvases {
  private tail: Promise<unknown> = Promise.resolve();
  private wait = 0;
  private retryAt = 0;
  private warnedUnlit = false;

  constructor(private readonly gpu: GpuHost | undefined) {}

  draw(hostDocument: Document, scene: Scene, width: number, height: number, stroke?: Ink): Promise<HTMLCanvasElement> {
    const drawn = this.tail.then(async () => {
      const onCard = await this.onCard(hostDocument, scene, width, height, stroke);
      if (onCard) return onCard;
      if (scene.lights.length > 0 && !this.warnedUnlit) {
        this.warnedUnlit = true;
        console.warn("Cascade ignored the scene's lights and materials: only solid faces drawn on a graphics card are lit.");
      }
      return renderSceneCanvas(hostDocument, scene, width, height, stroke);
    });
    this.tail = drawn.catch(() => {});
    return drawn;
  }

  /** Resolves when nothing asked so far is still being drawn. */
  async idle(): Promise<void> {
    await this.tail;
  }

  private async onCard(hostDocument: Document, scene: Scene, width: number, height: number, stroke?: Ink): Promise<HTMLCanvasElement | undefined> {
    if (!this.gpu || performance.now() < this.retryAt) return undefined;
    try {
      const { drawOnCard, hasShadedFaces } = await import('../../packages/runtime/src/geometry/gpu/index.js');
      // Asked before the card is, so that a page of lines never starts one.
      if (!scene.geometry.some(hasShadedFaces)) return undefined;
      const card = await optionalGpu(this.gpu, '\u0000scene-canvas');
      if (!card) {
        this.failed();
        return undefined;
      }
      const drawn = await drawOnCard(card, scene.geometry, { ...sceneOptions(hostDocument, scene, width, height, stroke), lights: scene.lights });
      this.wait = 0;
      return drawn as unknown as HTMLCanvasElement | undefined;
    } catch (error) {
      if (this.wait === 0) console.warn(`Cascade drew in software: ${error instanceof Error ? error.message : error}`);
      this.failed();
      return undefined;
    }
  }

  private failed(): void {
    this.wait = Math.min(LONGEST_WAIT, this.wait * 2 || FIRST_WAIT);
    this.retryAt = performance.now() + this.wait;
  }
}

/** The scene drawn in software. */
export function renderSceneCanvas(hostDocument: Document, scene: Scene, width: number, height: number, stroke?: Ink): HTMLCanvasElement {
  return renderScene(scene.geometry, {
    ...sceneOptions(hostDocument, scene, width, height, stroke),
    shade: solidShader(),
    copies: packedLayer,
  }) as unknown as HTMLCanvasElement;
}

function sceneOptions(hostDocument: Document, scene: Scene, width: number, height: number, stroke: Ink = [1, 1, 1, 1]) {
  return {
    camera: scene.camera ?? fitCamera(scene, width, height),
    size: [width, height] as [number, number],
    stroke: [...stroke] as [number, number, number, number],
    strokeWidth: 1,
    opacity: 1,
    pointRadius: 1,
    drawPoints: true,
    surface: (surfaceWidth: number, surfaceHeight: number) => {
      const canvas = hostDocument.createElement('canvas');
      canvas.width = surfaceWidth;
      canvas.height = surfaceHeight;
      return canvas as unknown as DrawingSurface;
    },
  };
}

function fitCamera(scene: Scene, width: number, height: number): Camera {
  const bounds = sceneBounds(scene);
  if (!bounds) return { ...CAMERA_DEFAULTS, projection: 'orthographic', resolution: [width, height] };
  const centerX = ((bounds.min[0] ?? 0) + (bounds.max[0] ?? 0)) / 2;
  const centerY = ((bounds.min[1] ?? 0) + (bounds.max[1] ?? 0)) / 2;
  const maxZ = bounds.max[2] ?? 0;
  const spanX = (bounds.max[0] ?? 0) - (bounds.min[0] ?? 0);
  const spanY = (bounds.max[1] ?? 0) - (bounds.min[1] ?? 0);
  const frameAspect = width / height;
  return {
    ...CAMERA_DEFAULTS,
    translate: [centerX, centerY, maxZ + Math.max(spanX, spanY, 1)],
    projection: 'orthographic',
    orthowidth: Math.max(spanX, spanY * frameAspect, 1) * 1.1,
    resolution: [width, height],
  };
}
