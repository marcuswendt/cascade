export interface PictureRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly aspect: number }

/** The picture on screen, relative to the panel: the largest image or canvas the Viewer shows. */
export function pictureElement(host: HTMLElement): HTMLImageElement | HTMLCanvasElement | null {
  let best = null, area = 0;
  for (const el of host.querySelectorAll<HTMLImageElement | HTMLCanvasElement>('.viewer img, .viewer canvas')) {
    const r = el.getBoundingClientRect();
    if (r.width * r.height > area) { area = r.width * r.height; best = el; }
  }
  return best;
}

export function pictureRect(host: HTMLElement): PictureRect | null {
  const el = pictureElement(host);
  if (!el) return null;
  const frame = host.getBoundingClientRect(), r = el.getBoundingClientRect();
  const aspect = el instanceof HTMLImageElement && el.naturalWidth ? el.naturalWidth / el.naturalHeight : r.width / r.height;
  return { x: r.x - frame.x, y: r.y - frame.y, width: r.width, height: r.height, aspect };
}
