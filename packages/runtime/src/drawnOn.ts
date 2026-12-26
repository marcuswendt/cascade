import type { GpuCapability } from "@cascade/contracts";

/**
 * How a node with an optional gpu draws. Its cache keys say so, because the two
 * ways give different pixels: an entry made one way is never served the other.
 */
export function drawnOn(gpu: GpuCapability | undefined): string {
  if (!gpu) return "software";
  const { vendor, architecture, device, description } = gpu.adapterInfo;
  return `card:${[vendor, architecture, device, description].filter(Boolean).join("/")}`;
}

/** What a cook that called `doNotCache` drew: it matches no key. */
export const OFF_KEY = "off-key";

/** Whether a node's outputs are not what its cache key says they are. */
export function isOffKey(node: { readonly drew?: string; readonly plannedOn?: string } | undefined): boolean {
  if (!node?.drew) return false;
  return node.drew === OFF_KEY || (node.plannedOn !== undefined && node.drew !== node.plannedOn);
}
