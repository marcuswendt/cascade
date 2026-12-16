/**
 * Where the Timeline's frame cache meets the Viewer.
 *
 * The Viewer registers itself as the surface: it can say what it shows, hand
 * back a picture of the frame just cooked, and lay a cached picture over its
 * live view. The Timeline does the rest. The newest Viewer to register wins,
 * which in Editor mode is the only one.
 *
 * Pictures are taken of the element the output is drawn into: a texture's
 * WebGPU canvas, a canvas or an image. A scene's WebGL canvas is not taken (its
 * buffer is gone once the browser has shown it), nor are text and typed views,
 * so those play as before, cooking every frame.
 */

export interface FrameSurface {
  /** What is on display, `node:output`, or null when it cannot be pictured. */
  source(): string | null;
  /** Brings the view up to date with the last cook and returns it as a picture. */
  capture(): Promise<ImageBitmap | null>;
  /** Lays a cached picture over the live view; null takes it away. */
  present(picture: ImageBitmap | null): void;
}

let current: FrameSurface | null = null;

export function registerFrameSurface(surface: FrameSurface): () => void {
  current = surface;
  return () => { if (current === surface) current = null; };
}

export function frameSurface(): FrameSurface | null {
  return current;
}

/** The element an output is drawn into, inside a Viewer's container. */
export function pictureIn(root: ParentNode | null | undefined): HTMLCanvasElement | HTMLImageElement | null {
  return root?.querySelector<HTMLCanvasElement | HTMLImageElement>('canvas:not([data-frame-overlay]), img') ?? null;
}

export async function snapshot(element: HTMLCanvasElement | HTMLImageElement | null): Promise<ImageBitmap | null> {
  if (!element || typeof createImageBitmap !== 'function') return null;
  try {
    if (element instanceof HTMLImageElement) {
      if (!element.complete || !element.naturalWidth) await element.decode();
    } else if (!element.width || !element.height) return null;
    return await createImageBitmap(element);
  } catch {
    return null; // a tainted or lost canvas: the frame is simply not cached
  }
}

/** Bytes a picture holds, for the cache's budget. */
export function pictureBytes(picture: ImageBitmap): number {
  return picture.width * picture.height * 4;
}

/**
 * A canvas laid exactly over the live picture, so pan and zoom still line up.
 * `root` must be positioned; the overlay never takes the pointer. It is made
 * the first time a picture is shown, so a Viewer that never replays a cached
 * frame holds nothing extra.
 */
export function createOverlay(root: HTMLElement) {
  let overlay: HTMLCanvasElement | null = null;
  return {
    show(picture: ImageBitmap | null, under: Element | null): void {
      if (!picture || !under) {
        if (overlay) overlay.style.display = 'none';
        return;
      }
      if (!overlay) {
        overlay = document.createElement('canvas');
        overlay.dataset.frameOverlay = '';
        overlay.style.cssText = 'position:absolute;pointer-events:none;display:none;z-index:5';
        root.appendChild(overlay);
      }
      const canvas = overlay;
      const box = under.getBoundingClientRect();
      const base = root.getBoundingClientRect();
      Object.assign(canvas.style, {
        display: 'block',
        left: `${box.left - base.left}px`,
        top: `${box.top - base.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      });
      if (canvas.width !== picture.width) canvas.width = picture.width;
      if (canvas.height !== picture.height) canvas.height = picture.height;
      const context = canvas.getContext('2d');
      context?.clearRect(0, 0, canvas.width, canvas.height);
      context?.drawImage(picture, 0, 0);
    },
    remove(): void {
      overlay?.remove();
      overlay = null;
    },
  };
}
