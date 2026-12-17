/**
 * Node version pins: `project.pulse-volume@2` in a graph names version 2 of
 * `project.pulse-volume`. A bare id means the current version, so a graph
 * without pins loads exactly as before and is never rewritten.
 *
 * Where a version lives (resolved by the host, server/src/nodeVersions.ts):
 * `nodes/<name>@<N>/` is a frozen copy of version N; `nodes/<name>/` is the
 * current version, whose definition `version` (1 when left out) also answers
 * `<name>@<that number>`. Pure string handling here, so the CLI, the server
 * and Studio read a pin the same way.
 */

export const MISSING_VERSION = "node/missing-version";
export const VERSION_MISMATCH = "node/version-mismatch";

export interface ModuleVersion {
  /** The id without the pin: `project.pulse-volume`. */
  readonly name: string;
  /** The pinned version, or null for a bare id (the current version). */
  readonly version: number | null;
}

/** `project.pulse-volume@2` -> `{ name: "project.pulse-volume", version: 2 }`; a bare id has `version: null`. */
export function parseModuleVersion(id: string): ModuleVersion {
  const match = /^(.+)@([1-9]\d*)$/.exec(id);
  return match ? { name: match[1], version: Number(match[2]) } : { name: id, version: null };
}
