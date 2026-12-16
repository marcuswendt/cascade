import { gateRatio } from '../../../packages/contracts/src/index.js';
import type { PaintRect } from './overlayPaint';

/** The crop gate: a frame drawn over the picture to compose in. It is paint on the overlay canvas, so no node or export sees it. */
export const GATES: readonly string[] = ['16:9', '1:1', '9:16', '4:5'];

/** A stored or declared gate as `w:h`, or null (off) when it is not one. */
export const readGate = (value: unknown): string | null => (typeof value === 'string' && gateRatio(value) !== null ? value.trim() : null);

/** The largest centred frame of `ratio` (width over height) inside `rect`. */
export function gateFrame(rect: PaintRect, ratio: number): PaintRect {
  const width = Math.min(rect.width, rect.height * ratio), height = width / ratio;
  return { x: rect.x + (rect.width - width) / 2, y: rect.y + (rect.height - height) / 2, width, height };
}

/** Dims the picture outside the frame and outlines it, dark under light so it reads on any picture. */
export function paintGate(ctx: CanvasRenderingContext2D, rect: PaintRect, gate: string | null): void {
  const ratio = gateRatio(gate);
  if (ratio === null) return;
  const frame = gateFrame(rect, ratio);
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.rect(frame.x, frame.y, frame.width, frame.height);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.fill('evenodd');
  for (const [color, width] of [['rgba(0, 0, 0, 0.5)', 3], ['rgba(255, 255, 255, 0.9)', 1]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.strokeRect(frame.x + 1.5, frame.y + 1.5, frame.width - 3, frame.height - 3);
  }
  ctx.restore();
}
