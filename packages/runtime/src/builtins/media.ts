import type { CascadeAbortSignal, FileCapability, ShellCapability } from "@cascade/contracts";

/**
 * What the `video` and `audio` libraries share: one way to run ffmpeg through
 * the host's `shell` capability, one way to name and reuse what it wrote, and
 * the clip and track values the nodes pass to each other.
 *
 * Every editing node (Trim, Concat, Crossfade, Retime, Loop, Fade, Mix ...)
 * renders its result to `.cascade-cache/video|audio/<name>-<key>.<ext>` and
 * passes on a small descriptor, so a chain of edits is a chain of cached files
 * and changing one prop at the end re-renders one step. The key is a hash of the
 * node's props and its inputs' files (path, size, modified time), so the same
 * graph on the same sources reuses the files and a changed source does not.
 *
 * Needs `ffmpeg` and `ffprobe` as `commands` in cascade.json (`"ffmpeg":
 * "ffmpeg"`); a missing one is reported with that line.
 */

/** A video the next node can read: a project path and what is known about it. */
export interface Clip {
  readonly kind: "video.clip";
  /** Project-relative (or absolute when the source is outside the project). */
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly frames: number;
  /** Seconds. */
  readonly duration: number;
  readonly hasAudio: boolean;
  /** Set when the file stores RGB. */
  readonly rgb?: true;
  /**
   * Set while the clip is lazy: `path` is where the file will be written, and
   * nothing has been rendered yet. Editing nodes extend the recipe and the sink
   * (Encode) renders it as one ffmpeg graph; anything that needs the file calls
   * `realise` (video/fuse.ts).
   */
  readonly recipe?: Recipe;
}

/** What a lazy clip is made of: source files and the filters between them. `as` is the planned file of a step. */
export type Recipe =
  | { readonly op: "file"; readonly path: string; readonly audio: boolean }
  | { readonly op: "chain"; readonly from: Recipe; readonly v: string; readonly a: string; readonly as?: string }
  | { readonly op: "concat"; readonly from: readonly Recipe[]; readonly v: string; readonly audio: boolean; readonly as?: string }
  | { readonly op: "xfade"; readonly from: readonly [Recipe, Recipe]; readonly v: string; readonly xfade: string; readonly acrossfade: string; readonly audio: boolean; readonly as?: string };

/** An audio file the next node can read. */
export interface Track {
  readonly kind: "audio.track";
  readonly path: string;
  /** Seconds. */
  readonly duration: number;
  readonly channels: number;
  readonly sampleRate: number;
}

export interface MediaContext {
  readonly nodeId: string;
  readonly signal: CascadeAbortSignal;
  readonly capabilities: { readonly shell: ShellCapability; readonly files: FileCapability };
}

export const VIDEO_CACHE = ".cascade-cache/video";
export const AUDIO_CACHE = ".cascade-cache/audio";

const FIX = 'Add "ffmpeg": "ffmpeg" and "ffprobe": "ffprobe" under "commands" in cascade.json (and "libraries": ["video"] or ["audio"]), and install ffmpeg (brew install ffmpeg).';

/** A stable 14-hex-digit hash of a string (cyrb53); names cache files, never a security measure. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/** UTF-8 bytes of a string (this package has no TextEncoder in its lib). */
export function textToBytes(text: string): Uint8Array {
  const bytes: number[] = [];
  const encoded = encodeURIComponent(text);
  for (let index = 0; index < encoded.length; index++) {
    if (encoded[index] === "%") { bytes.push(parseInt(encoded.slice(index + 1, index + 3), 16)); index += 2; }
    else bytes.push(encoded.charCodeAt(index));
  }
  return Uint8Array.from(bytes);
}

/** A string from bytes written by `textToBytes`. */
export function bytesToText(bytes: Uint8Array): string {
  let encoded = "";
  for (const byte of bytes) encoded += `%${byte.toString(16).padStart(2, "0")}`;
  try { return decodeURIComponent(encoded); } catch { return ""; }
}

/** The path of a clip, track or plain string input; null when nothing usable is wired. */
export function pathOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  const path = (value as { path?: unknown } | null | undefined)?.path;
  return typeof path === "string" && path ? path : null;
}

export function asClip(value: unknown, who: string): Clip {
  const clip = value as Partial<Clip> | null | undefined;
  if (!clip || clip.kind !== "video.clip" || typeof clip.path !== "string") {
    throw new Error(`${who}: wire a clip into "clip" (from cascade.video.Source, Trim, Concat, Crossfade, Retime or Loop), not ${value === undefined || value === null ? "nothing" : typeof value}.`);
  }
  return clip as Clip;
}

export function asTrack(value: unknown, who: string): Track {
  const track = value as Partial<Track> | null | undefined;
  if (!track || track.kind !== "audio.track" || typeof track.path !== "string") {
    throw new Error(`${who}: wire an audio track (from cascade.audio.Source, Mix, Fade or Loudness), not ${value === undefined || value === null ? "nothing" : typeof value}.`);
  }
  return track as Track;
}

/** Whether an error says the host refused or could not find a command (the one classifier every node library uses). */
export const isCommandRefused = (message: string): boolean => /not allowed|not available|COMMAND_NOT_ALLOWED|MISSING_EXECUTABLE/i.test(message);

/** The cache key for a list of parts: a hash of their JSON, so equal parts give equal names. */
export const contentKey = (...parts: readonly unknown[]): string => hashText(JSON.stringify(parts));

/** `<dir>/<name>-<key>[.<ext>]`: the one way cache files are named. */
export const artefactPath = (dir: string, name: string, key: string, ext?: string): string => `${dir}/${name}-${key}${ext ? `.${ext}` : ""}`;

/** Make a folder (ffmpeg does not): a file write inside it does. */
export async function ensureFolder(context: MediaContext, folder: string): Promise<void> {
  await context.capabilities.files.write(`${folder}/.keep`, new Uint8Array(), { signal: context.signal });
}

/**
 * ffmpeg with the flags every call here wants: no stdin, overwrite, errors only.
 * `output` is the one file it writes: it appears whole when ffmpeg succeeds, and
 * a stopped or failed run leaves the file that was there.
 */
export const runFfmpeg = (context: MediaContext, who: string, args: readonly string[], output?: string) =>
  runTool(context, who, "ffmpeg", ["-nostdin", "-y", "-loglevel", "error", ...args], output);

/** Run a command through the shell capability; a non-zero exit or a missing command is an error that names the fix. */
export async function runTool(context: MediaContext, who: string, command: "ffmpeg" | "ffprobe", args: readonly string[], output?: string): Promise<{ stdout: string; stderr: string }> {
  let result;
  try {
    result = await context.capabilities.shell.run(command, args, { timeout: 30 * 60_000, signal: context.signal, ...(output ? { output } : {}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isCommandRefused(message)) throw new Error(`${who}: ${message}. ${FIX}`);
    const stderr = (error as { result?: { stderr?: string } }).result?.stderr;
    throw new Error(`${who}: ${command} failed: ${(stderr || message).trim().split("\n").slice(-4).join(" | ")}`);
  }
  if (result.code !== 0) {
    throw new Error(`${who}: ${command} exited ${result.code}: ${result.stderr.trim().split("\n").slice(-4).join(" | ")}`);
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

function parseRate(rate: string | undefined): number {
  const [top, bottom = "1"] = (rate ?? "").split("/");
  const value = Number(top) / Number(bottom);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

interface ProbeStream {
  codec_type?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  nb_frames?: string;
  duration?: string;
  channels?: number;
  sample_rate?: string;
}

/** One ffprobe call: the facts the nodes need about a file. */
export async function probe(context: MediaContext, who: string, path: string): Promise<{ clip: Clip | null; track: Track | null }> {
  const { stdout } = await runTool(context, who, "ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path]);
  let data: { streams?: ProbeStream[]; format?: { duration?: string } };
  try { data = JSON.parse(stdout); } catch { throw new Error(`${who}: ffprobe gave no readable answer for ${path}; is it a media file?`); }
  const streams = data.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const formatDuration = Number(data.format?.duration);
  let clip: Clip | null = null;
  if (video?.width && video.height) {
    const fps = parseRate(video.avg_frame_rate) || parseRate(video.r_frame_rate) || 25;
    const duration = Number(video.duration) || formatDuration || 0;
    const counted = Number(video.nb_frames);
    clip = {
      kind: "video.clip",
      path,
      width: video.width,
      height: video.height,
      fps: Math.round(fps * 1000) / 1000,
      frames: Number.isFinite(counted) && counted > 0 ? counted : Math.round(duration * fps),
      duration,
      hasAudio: Boolean(audio),
      ...(/rgb|bgr|gbr|pal8/.test(video.pix_fmt ?? "") ? { rgb: true } : {}),
    };
  }
  const track: Track | null = audio
    ? { kind: "audio.track", path, duration: Number(audio.duration) || formatDuration || 0, channels: audio.channels ?? 2, sampleRate: Number(audio.sample_rate) || 48000 }
    : null;
  if (!clip && !track) throw new Error(`${who}: ${path} has no video or audio stream`);
  return { clip, track };
}

/** `path` + size + modified time, so a re-rendered source gives a new key. */
export async function fingerprint(context: MediaContext, path: string): Promise<string> {
  try {
    const stat = await context.capabilities.files.stat(path, { signal: context.signal });
    return stat ? `${path}:${stat.size}:${stat.modifiedAt ?? 0}` : `${path}:none`;
  } catch {
    return `${path}:outside`;
  }
}

/** Where `materialise` writes: name, props and the sources' fingerprints give the key. */
export async function keyedPath(
  context: MediaContext,
  options: { name: string; ext: string; dir: string; parts: readonly unknown[]; sources: readonly string[] },
): Promise<string> {
  const prints = await Promise.all(options.sources.map((source) => fingerprint(context, source)));
  return artefactPath(options.dir, options.name, contentKey(options.name, options.parts, prints), options.ext);
}

/**
 * Render once, reuse after. `parts` is everything the file depends on (the
 * node's props and its inputs' paths); the sources' fingerprints are added
 * here. `build` receives the output path and returns the ffmpeg arguments.
 */
export async function materialise(
  context: MediaContext,
  options: { who: string; name: string; ext: string; dir: string; parts: readonly unknown[]; sources: readonly string[]; build: (out: string) => string[] | Promise<string[]> },
): Promise<{ out: string; cached: boolean }> {
  const out = await keyedPath(context, options);
  const { files, } = context.capabilities;
  if (await files.stat(out, { signal: context.signal })) return { out, cached: true };
  await ensureFolder(context, options.dir);
  await runFfmpeg(context, options.who, await options.build(out), out);
  return { out, cached: false };
}

/**
 * Make the folder of an output file (ffmpeg does not). A file write makes it,
 * and the host only writes under `.cascade-cache/` and the folders cascade.json
 * `writes` lists, so a refusal says which line to add.
 */
export async function ensureFolderOf(context: MediaContext, who: string, file: string): Promise<void> {
  const slash = file.lastIndexOf("/");
  if (slash <= 0) return;
  const folder = file.slice(0, slash);
  try {
    await ensureFolder(context, folder);
  } catch (error) {
    throw new Error(`${who}: cannot write to ${folder}/ (${error instanceof Error ? error.message : String(error)}). Add "${folder.split("/")[0]}" to "writes" in cascade.json, or leave the output empty to write under .cascade-cache/video/.`);
  }
}

/** Deterministic H.264 for the files between nodes: near-lossless, no metadata or timestamps. */
export const INTERMEDIATE_VIDEO = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-movflags", "+faststart"] as const;
export const INTERMEDIATE_AUDIO = ["-c:a", "aac", "-b:a", "256k", "-ar", "48000"] as const;

/** Describe a file this node just wrote. */
export async function describeClip(context: MediaContext, who: string, path: string): Promise<Clip> {
  const { clip } = await probe(context, who, path);
  if (!clip) throw new Error(`${who}: ffmpeg wrote ${path} but it has no video stream`);
  return clip;
}

/** `scale`, `crop` or `pad` to a size, then a square pixel and an even frame rate, as a filter chain. */
export function conform(width: number, height: number, fit: string): string {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const h = Math.max(2, Math.round(height / 2) * 2);
  if (fit === "stretch") return `scale=${w}:${h},setsar=1`;
  if (fit === "contain") return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`;
}

/** ffmpeg's `atempo` takes 0.5 to 2 per stage; chain stages for anything outside it. */
export function atempoChain(speed: number): string {
  const stages: number[] = [];
  let rest = speed;
  while (rest > 2) { stages.push(2); rest /= 2; }
  while (rest < 0.5) { stages.push(0.5); rest /= 0.5; }
  stages.push(rest);
  return stages.map((value) => `atempo=${Number(value.toFixed(6))}`).join(",");
}

/** `map` with at most `limit` calls in flight; results keep the order of `items`. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

/** A file name part with nothing a shell or filesystem trips on. */
export function safe(value: string): string {
  return value.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "") || "media";
}
