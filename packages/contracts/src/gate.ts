/** A crop gate: `"16:9"`, or a named ratio. */
export type ViewportGate = string | Readonly<{ label: string; ratio: number }>;

/** Width over height of a gate, or null when it is not one. */
export function gateRatio(gate: unknown): number | null {
  if (typeof gate === "string") {
    const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(gate.trim());
    const ratio = match ? Number(match[1]) / Number(match[2]) : NaN;
    return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
  }
  const named = gate as { label?: unknown; ratio?: unknown } | null;
  return typeof named === "object" && named !== null && typeof named.label === "string" && named.label !== ""
    && typeof named.ratio === "number" && Number.isFinite(named.ratio) && named.ratio > 0 ? named.ratio : null;
}
