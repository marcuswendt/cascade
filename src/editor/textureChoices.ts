/**
 * What the Viewer shows of a texture output: the channel, layer and range, and
 * the one line it says when there is no picture. No GPU here; textureView.ts draws.
 */
import { isTextureHandle, textureAlive } from '../../packages/runtime/src/textures.js';

export type Channel = 'rgb' | 'r' | 'g' | 'b' | 'a';
export type Range = 'auto' | 'unit';

export interface Choice {
  channel?: Channel;
  layer?: number;
  /** Unset until someone picks one: the values decide (`rangeFor`). */
  range?: Range;
}

/** The smallest and largest finite value, or null when there is none. */
export type Extent = { readonly lo: number; readonly hi: number } | null;

/** Per node and output, until the page reloads. Never saved to the graph. */
const choices = new Map<string, Choice>();

export function choiceFor(key: string): Choice {
  let choice = choices.get(key);
  if (!choice) choices.set(key, choice = {});
  return choice;
}

/** How many channels a format has, or 0 when its values cannot be drawn (integer, depth, compressed). */
export function channelCount(format: string): number {
  if (format === 'rg11b10ufloat') return 3;
  if (format === 'rgb10a2unorm') return 4;
  const match = /^(rgba|bgra|rg|r)\d+(float|unorm|snorm)(-srgb)?$/.exec(format);
  return match ? match[1].length : 0;
}

export function channelsOf(format: string): Channel[] {
  const single = (['r', 'g', 'b', 'a'] as const).slice(0, channelCount(format));
  return single.length > 1 ? ['rgb', ...single] : single;
}

/** The choice that applies to this texture: one its format or layers no longer have falls back. */
export function shownOf(choice: Choice, texture: { format: string; layers: number }): { channel: Channel; layer: number } {
  const channels = channelsOf(texture.format);
  return {
    channel: choice.channel && channels.includes(choice.channel) ? choice.channel : channels[0],
    layer: Math.min(choice.layer ?? 0, texture.layers - 1),
  };
}

/** The picked range; otherwise 0 to 1 for three or four channels whose values fit in it, and Auto for the rest. */
export function rangeFor(choice: Choice, format: string, extent: Extent): Range {
  if (choice.range) return choice.range;
  return channelCount(format) >= 3 && (!extent || (extent.lo >= 0 && extent.hi <= 1)) ? 'unit' : 'auto';
}

/** Why there is no picture, in one line, or null when there is one. */
export function textureProblem(value: unknown, cookState: string): string | null {
  if (!isTextureHandle(value)) {
    if (cookState === 'error') return 'This stage failed, so it has no texture';
    return cookState === 'clean' ? 'This stage made nothing for the current settings' : 'Waiting for this stage to cook';
  }
  if (!textureAlive(value)) return 'This texture is gone; cook the node again';
  if (value.width * value.height === 1) return 'This stage made nothing for the current settings';
  return channelCount(value.format) ? null : `The Viewer cannot draw ${value.format} textures`;
}

/** A number at the precision a 32-bit float carries. */
export function formatNumber(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(7))) : String(value);
}
