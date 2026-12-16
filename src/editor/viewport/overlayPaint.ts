import type { OverlayDrawing } from './overlayScene';
import type { HandlePart, HandleTool } from './transformHandles';

/** Puts an overlay on a 2D canvas. Positions arrive worked out; nothing here knows about cameras. */
export interface PaintRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const HALO = 'rgba(0, 0, 0, 0.45)';

export function paintOverlay(ctx: CanvasRenderingContext2D, { strokes, marks }: OverlayDrawing, rect: PaintRect, backdrop: string | null, clip: PaintRect = rect): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  if (backdrop) { ctx.fillStyle = backdrop; ctx.fillRect(clip.x, clip.y, clip.width, clip.height); }
  ctx.lineCap = 'round';
  for (const stroke of strokes) {
    ctx.beginPath();
    let x = NaN, y = NaN;
    for (const [ax, ay, bx, by] of stroke.segments) {
      // One path while the pieces join, so dashes run on round a circle.
      if (ax !== x || ay !== y) ctx.moveTo(rect.x + ax * rect.width, rect.y + ay * rect.height);
      ctx.lineTo(rect.x + bx * rect.width, rect.y + by * rect.height);
      x = bx; y = by;
    }
    ctx.setLineDash(stroke.dashed ? [5, 5] : []);
    ctx.globalAlpha = stroke.alpha;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
  ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const mark of marks) {
    const x = rect.x + mark.at[0] * rect.width, y = rect.y + mark.at[1] * rect.height;
    if (mark.size !== undefined) { ctx.beginPath(); ctx.arc(x, y, mark.size / 2, 0, 2 * Math.PI); ctx.fillStyle = mark.color; ctx.fill(); }
    if (mark.text !== undefined) {
      ctx.strokeStyle = HALO; ctx.lineWidth = 3; ctx.strokeText(mark.text, x + 8, y);
      ctx.fillStyle = mark.color; ctx.fillText(mark.text, x + 8, y);
    }
  }
  ctx.restore();
}

export function paintHandles(ctx: CanvasRenderingContext2D, parts: readonly HandlePart[], tool: HandleTool, rect: PaintRect, hot: HandlePart['axis'] | undefined): void {
  ctx.save();
  ctx.translate(rect.x, rect.y);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const part of parts) {
    const lit = hot === part.axis, color = lit ? '#fff04d' : part.color, [x, y] = part.points[part.points.length - 1]!;
    if (part.points.length > 1) {
      ctx.beginPath();
      part.points.forEach((point, i) => (i ? ctx.lineTo(point[0], point[1]) : ctx.moveTo(point[0], point[1])));
      ctx.strokeStyle = HALO; ctx.lineWidth = lit ? 6 : 5; ctx.stroke();
      ctx.strokeStyle = color; ctx.lineWidth = lit ? 3 : 2; ctx.stroke();
    }
    if (tool === 'rotate') continue;
    ctx.beginPath();
    if (tool === 'scale' || part.axis === null) ctx.rect(x - 5, y - 5, 10, 10);
    else {
      const from = part.points[0]!, angle = Math.atan2(y - from[1], x - from[0]), c = Math.cos(angle), s = Math.sin(angle);
      for (const [along, side] of [[9, 0], [-4, 5.5], [-4, -5.5]] as const) ctx.lineTo(x + c * along - s * side, y + s * along + c * side);
      ctx.closePath();
    }
    ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = HALO; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.restore();
}
