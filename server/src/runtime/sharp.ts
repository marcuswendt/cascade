/**
 * The one place sharp is loaded: on first use, not at import time, and once.
 *
 * `sharp` ships its platform binaries as optional dependencies, so an install
 * that skips them (or a platform with no prebuild) leaves the JS present and
 * the binary missing. A top-level import then throws while the module graph is
 * still loading and kills the whole CLI before it prints anything. Deferring it
 * confines the failure to the one caller that needs sharp. A missing binary does
 * not appear on a retry, so the failure is cached too.
 */
export type SharpFactory = typeof import('sharp').default;

let sharpLoad: Promise<SharpFactory | null> | undefined;
let sharpFailure = '';

/** sharp, loaded once; null when its native binary is missing. */
export function loadSharp(): Promise<SharpFactory | null> {
  sharpLoad ??= import('sharp').then(
    (module) => module.default,
    (err) => {
      sharpFailure = err instanceof Error ? err.message : String(err);
      return null;
    },
  );
  return sharpLoad;
}

/** sharp, or an Error whose message the caller words from the load failure. */
export async function requireSharp(describe: (reason: string) => string): Promise<SharpFactory> {
  const sharp = await loadSharp();
  if (!sharp) throw new Error(describe(sharpFailure));
  return sharp;
}
