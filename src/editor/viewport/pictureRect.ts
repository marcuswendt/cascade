export interface PictureRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly aspect: number }

/** The picture on screen, relative to the panel: the largest image or canvas the Viewer shows. */
function pictureElement(host: HTMLElement): HTMLImageElement | HTMLCanvasElement | null {
  let best = null, area = 0;
  for (const el of host.querySelectorAll<HTMLImageElement | HTMLCanvasElement>('.viewer img, .viewer canvas')) {
    const r = el.getBoundingClientRect();
    if (r.width * r.height > area) { area = r.width * r.height; best = el; }
  }
  return best;
}

/**
 * In Fill (FillView sets `data-fill-aspect` on the panel) the rectangle is the
 * output frame inside the overscanned picture, which is what the camera props
 * frame, and `picture` is the whole picture.
 */
export function pictureRect(host: HTMLElement): (PictureRect & { readonly picture?: PictureRect }) | null {
  const el = pictureElement(host);
  if (!el) return null;
  const frame = host.getBoundingClientRect(), r = el.getBoundingClientRect();
  const aspect = el instanceof HTMLImageElement && el.naturalWidth ? el.naturalWidth / el.naturalHeight : r.width / r.height;
  const picture = { x: r.x - frame.x, y: r.y - frame.y, width: r.width, height: r.height, aspect };
  const fill = Number(host.dataset.fillAspect);
  if (!(fill > 0)) return picture;
  const width = Math.min(picture.width, picture.height * fill), height = width / fill;
  return { x: picture.x + (picture.width - width) / 2, y: picture.y + (picture.height - height) / 2, width, height, aspect: fill, picture };
}
