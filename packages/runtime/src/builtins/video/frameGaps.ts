import { mapLimit, type MediaContext } from "../media.js";

/**
 * Missing frames, found before an encode: ffmpeg stops at the first one, exits
 * 0 and leaves a short film. `files` answers only for project paths, so an
 * absolute path cannot be checked here.
 */

/** Refuse a wired list with a missing frame. False when some frame could not be checked. */
export async function checkFrames(media: MediaContext, who: string, paths: readonly (string | null)[]): Promise<boolean> {
  const states = await mapLimit(paths, 32, async (path) => {
    if (!path) return "empty";
    if (path.startsWith("/")) return "unknown";
    try {
      return await media.capabilities.files.stat(path, { signal: media.signal }) ? "there" : "missing";
    } catch {
      return "unknown"; // Outside what the project may read.
    }
  });
  const bad = states.findIndex((state) => state === "empty" || state === "missing");
  if (bad >= 0) {
    const where = `frame ${bad + 1} of ${paths.length}`;
    throw new Error(`${who}: ${paths[bad] ? `${where}, ${paths[bad]}, is missing` : `${where} carries no file`}. Render it, or take it out of the list.`);
  }
  return !states.includes("unknown");
}

/** Refuse a pattern with a gap: a frame that is missing while a later one exists. The plain end is no gap. */
export async function checkPattern(media: MediaContext, who: string, pattern: string, start: number): Promise<void> {
  const match = /^((?:.*\/)?)([^/%]*)%(?:0?(\d+))?d([^/%]*)$/.exec(pattern);
  if (!match || match[1]!.includes("%") || pattern.startsWith("/")) return;
  const [, folder = "", before = "", width = "0", after = ""] = match;
  const name = (frame: number): string => `${before}${String(frame).padStart(Number(width), "0")}${after}`;
  // A folder outside what the project may read cannot be checked; ffmpeg gives its own answer.
  const names = await media.capabilities.files.list(folder || ".", { signal: media.signal }).catch(() => []);
  const there = new Set<number>();
  for (const file of names) {
    const frame = Number(file.slice(before.length, file.length - after.length));
    if (Number.isInteger(frame) && frame >= start && name(frame) === file) there.add(frame);
  }
  const last = [...there].reduce((top, frame) => Math.max(top, frame), -1);
  for (let frame = start; frame < last; frame++) {
    if (!there.has(frame)) {
      throw new Error(`${who}: ${folder}${name(frame)} is missing, but later frames up to ${name(last)} exist. Render it, set "startNumber" to the first frame, or move the later frames away.`);
    }
  }
}
