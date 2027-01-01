import type { NodeExecutionContext } from "@cascade/contracts";

import type {
  concatDefinition,
  crossfadeDefinition,
  frameDefinition,
  framesDefinition,
  gifDefinition,
  loopDefinition,
  perFrameDefinition,
  retimeDefinition,
  sourceDefinition,
  trimDefinition,
} from "./definitions.js";
import {
  VIDEO_CACHE,
  artefactPath,
  asClip,
  atempoChain,
  bytesToText,
  conform,
  contentKey,
  describeClip,
  ensureFolder,
  ensureFolderOf,
  fingerprint,
  isCommandRefused,
  mapLimit,
  materialise,
  pathOf,
  probe,
  runFfmpeg,
  safe,
  textToBytes,
  type Clip,
  type MediaContext,
} from "../media.js";
import { rgbToFilm } from "./colour.js";
import { lazyClip, plain, realise, recipeOf, shape, tail } from "./fuse.js";

/** Seconds as ffmpeg wants them: millisecond precision, no exponent. */
const sec = (value: number): string => (Math.round(value * 1000) / 1000).toFixed(3);

/** The even size `conform` gives. */
const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);

/** How many frame seeks run at once. */
const SEEK_PARALLEL = 4;

const who = (name: string): string => `cascade.video.${name}`;

/** The `-vf` and `-af` for cutting a range out of a clip (frame-exact for frames, by time otherwise), and the range in seconds. */
function cutFilters(clip: Clip, start: number, end: number, unit: "seconds" | "frames"): { v: string; a: string; startSeconds: number; endSeconds: number } {
  const startSeconds = unit === "frames" ? start / clip.fps : start;
  const endSeconds = unit === "frames" ? end / clip.fps : end;
  const v = unit === "frames"
    ? `trim=start_frame=${Math.round(start)}${end > 0 ? `:end_frame=${Math.round(end)}` : ""},setpts=PTS-STARTPTS`
    : `trim=start=${sec(start)}${end > 0 ? `:end=${sec(end)}` : ""},setpts=PTS-STARTPTS`;
  const a = `atrim=start=${sec(startSeconds)}${end > 0 ? `:end=${sec(endSeconds)}` : ""},asetpts=PTS-STARTPTS`;
  return { v, a, startSeconds, endSeconds };
}

function checkRange(name: string, clip: Clip, startSeconds: number, endSeconds: number): void {
  if (endSeconds > 0 && endSeconds <= startSeconds) throw new Error(`${who(name)}: end (${sec(endSeconds)} s) must be after start (${sec(startSeconds)} s).`);
  if (startSeconds >= clip.duration) throw new Error(`${who(name)}: start (${sec(startSeconds)} s) is past the end of ${clip.path} (${sec(clip.duration)} s long).`);
}

export async function executeSource(context: NodeExecutionContext<typeof sourceDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const file = props.file.trim();
  if (!file) return;
  const original = (await probe(media, who("Source"), file)).clip;
  if (!original) throw new Error(`${who("Source")}: ${file} has no video stream; use cascade.audio.Source for audio files.`);
  const [width = 0, height = 0] = props.size;
  const resize = width > 0 || height > 0;
  const rescale = props.fps > 0 && Math.abs(props.fps - original.fps) > 0.001;
  const cutting = props.start > 0 || props.end > 0;
  let clip = original;
  if (resize || rescale || cutting) {
    if (props.end > 0 && props.end <= props.start) throw new Error(`${who("Source")}: end frame (${props.end}) must be after the first frame (${props.start}); 0 means to the end.`);
    if (props.start >= original.frames) throw new Error(`${who("Source")}: first frame ${props.start} is past the end of ${file} (${original.frames} frames).`);
    const outW = width > 0 ? width : height > 0 ? Math.round((original.width * height) / original.height) : original.width;
    const outH = height > 0 ? height : width > 0 ? Math.round((original.height * width) / original.width) : original.height;
    const cut = cutFilters(original, props.start, props.end, "frames");
    const video = [cut.v, ...(resize ? [conform(outW, outH, props.fit)] : []), ...(rescale ? [`fps=${props.fps}`] : [])].join(",");
    const kept = Math.min(props.end > 0 ? props.end : original.frames, original.frames) - props.start;
    const frames = Math.max(1, Math.round(rescale ? (kept / original.fps) * props.fps : kept));
    clip = await lazyClip(media, `source-${safe(file.split("/").pop() ?? "clip")}`,
      { op: "chain", from: { op: "file", path: file, audio: original.hasAudio }, v: video, a: cut.a },
      shape(resize ? even(outW) : original.width, resize ? even(outH) : original.height, rescale ? props.fps : original.fps, frames, original.hasAudio));
  }
  context.outputs.clip.set(clip as never);
  context.outputs.info.set(plain(clip) as never);
  context.outputs.frames.set(props.extractFrames ? await extractFrames(media, await realise(media, who("Source"), clip)) : []);
}

/** Every frame of a clip as numbered PNGs in the cache; the list of paths. `clip.frames` can be an estimate above what ffmpeg wrote. */
async function extractFrames(media: MediaContext, clip: Clip): Promise<string[]> {
  const { files } = media.capabilities;
  const dir = artefactPath(VIDEO_CACHE, "frames", contentKey(clip.path, await fingerprint(media, clip.path)));
  // Holds the number of frames, written after the last one: a stopped extraction leaves a folder without it, and runs again.
  const done = `${dir}/.done`;
  const paths = (written: number) => Array.from({ length: Math.min(clip.frames, written) }, (_, index) => `${dir}/f${String(index).padStart(5, "0")}.png`);
  if (await files.stat(done, { signal: media.signal })) return paths(Number(bytesToText(await files.read(done, { signal: media.signal }))));
  await ensureFolder(media, dir);
  await runFfmpeg(media, who("Source"), ["-i", clip.path, "-start_number", "0", `${dir}/f%05d.png`]);
  const written = (await files.list(dir, { signal: media.signal })).filter((name) => /^f\d+\.png$/.test(name)).length;
  await files.write(done, textToBytes(String(written)), { signal: media.signal });
  return paths(written);
}

/**
 * One frame as a PNG in the cache. ffmpeg keeps the first frame that starts at or after the seek time, so inside
 * the last frame it finds none, exits 0 and writes nothing: then decode to the end from ever further back, keeping the last.
 */
async function still(media: MediaContext, name: string, clip: Clip, seconds: number, file: string, parts: readonly unknown[]): Promise<string> {
  const { out } = await materialise(media, {
    who: who(name), name: file, ext: "png", dir: VIDEO_CACHE, parts, sources: [clip.path],
    build: (target) => ["-ss", sec(seconds), "-i", clip.path, "-frames:v", "1", target],
  });
  for (let back = 1, from = seconds; !await media.capabilities.files.stat(out, { signal: media.signal }); back *= 4) {
    if (from <= 0) throw new Error(`${who(name)}: ffmpeg found no frame in ${clip.path} at ${sec(seconds)} s or before it.`);
    from = Math.max(0, seconds - back);
    await runFfmpeg(media, who(name), ["-ss", sec(from), "-i", clip.path, "-fps_mode", "passthrough", "-update", "1", out], out);
  }
  return out;
}

export async function executeFrame(context: NodeExecutionContext<typeof frameDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const wired = context.inputs.clip as unknown;
  const file = pathOf(wired) ?? props.file.trim();
  if (!file) return;
  const clip = wired ? await realise(media, who("Frame"), asClip(wired, who("Frame"))) :await describeClip(media, who("Frame"), file);
  const index = props.time >= 0 ? Math.floor(props.time * clip.fps + 1e-6) : props.index;
  const clamped = Math.max(0, Math.min(Math.max(clip.frames - 1, 0), index));
  // Half a frame in, which gives the frame after `clamped` (see `still`), and the last one at the end.
  const out = await still(media, "Frame", clip, (clamped + 0.5) / clip.fps, `frame-${safe(clip.path.split("/").pop() ?? "clip")}-${clamped}`, [clamped]);
  context.outputs.image.set({ path: out, size: [clip.width, clip.height], channels: "rgba", depth: "u8", space: "srgb" } as never);
}

/** "0.25", "25%" or "2.5" as a list of numbers with their kind. */
function numberList(text: string): { value: number; percent: boolean }[] {
  return text.split(/[,\s]+/).filter(Boolean).map((part) => ({ value: Number(part.replace("%", "")), percent: part.endsWith("%") }))
    .filter((entry) => Number.isFinite(entry.value));
}

export async function executeFrames(context: NodeExecutionContext<typeof framesDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const wired = context.inputs.clip as unknown;
  const file = pathOf(wired) ?? props.file.trim();
  if (!file) return;
  const clip = wired ? await realise(media, who("Frames"), asClip(wired, who("Frames"))) :await describeClip(media, who("Frames"), file);
  const last = Math.max(0, clip.duration - 0.5 / clip.fps);
  const requested: number[] = [
    ...numberList(props.times).map((entry) => entry.value),
    ...numberList(props.fractions).map((entry) => clip.duration * (entry.percent || entry.value > 1 ? entry.value / 100 : entry.value)),
  ];
  const count = Math.max(1, props.count);
  if (requested.length === 0) requested.push(...Array.from({ length: count }, (_, index) => (clip.duration * (index + 0.5)) / count));
  const times = requested.map((wanted) => Math.round(Math.min(last, Math.max(0, wanted)) * 1000) / 1000);
  // Seeks are independent processes: four at a time, one per distinct time (a time asked for twice
  // names one file, and two overlapping seeks for it would both run), results kept in request order.
  const distinct = [...new Set(times)];
  const files = await mapLimit(distinct, SEEK_PARALLEL, (seconds) => still(media, "Frames", clip, seconds, `frames-${safe(clip.path.split("/").pop() ?? "clip")}`, [seconds]));
  const frames = times.map((seconds) => ({ seconds, label: `${Math.round(seconds * 10) / 10}s`, file: files[distinct.indexOf(seconds)]! }));
  context.outputs.list.set(frames.map((frame) => ({ path: frame.file, label: frame.label, seconds: frame.seconds })) as never);
  context.outputs.labels.set(frames.map((frame) => frame.label).join("\n") as never);
  context.outputs.info.set({ path: clip.path, duration: clip.duration, frames } as never);
}

export async function executeTrim(context: NodeExecutionContext<typeof trimDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const clip = asClip(context.inputs.clip, who("Trim"));
  const unit = props.unit === "frames" ? "frames" : "seconds";
  const cut = cutFilters(clip, props.start, props.end, unit);
  checkRange("Trim", clip, cut.startSeconds, cut.endSeconds);
  if (props.start === 0 && props.end === 0) { context.outputs.clip.set(clip as never); return; }
  const kept = unit === "frames"
    ? Math.min(props.end > 0 ? props.end : clip.frames, clip.frames) - props.start
    : (Math.min(props.end > 0 ? props.end : clip.duration, clip.duration) - props.start) * clip.fps;
  context.outputs.clip.set(await lazyClip(media, "trim", { op: "chain", from: recipeOf(clip), v: cut.v, a: cut.a },
    shape(clip.width, clip.height, clip.fps, Math.max(1, Math.round(kept)), clip.hasAudio)) as never);
}

export async function executeConcat(context: NodeExecutionContext<typeof concatDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const clips = (context.inputs.clips as unknown[]).filter((value) => value !== undefined && value !== null).map((value) => asClip(value, who("Concat")));
  if (!clips.length) return;
  if (clips.length === 1) { context.outputs.clip.set(clips[0] as never); return; }
  const first = clips[0]!;
  const [width = 0, height = 0] = props.size;
  const outW = width > 0 ? width : first.width;
  const outH = height > 0 ? height : first.height;
  const fps = props.fps > 0 ? props.fps : first.fps;
  const withAudio = clips.every((clip) => clip.hasAudio);
  const seconds = clips.reduce((sum, clip) => sum + clip.duration, 0);
  context.outputs.clip.set(await lazyClip(media, "concat",
    { op: "concat", from: clips.map(recipeOf), v: `${conform(outW, outH, props.fit)},fps=${fps},format=yuv420p`, audio: withAudio },
    shape(even(outW), even(outH), fps, Math.max(1, Math.round(seconds * fps)), withAudio)) as never);
}

export async function executeCrossfade(context: NodeExecutionContext<typeof crossfadeDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!context.inputs.a || !context.inputs.b) return;
  const a = asClip(context.inputs.a, who("Crossfade"));
  const b = asClip(context.inputs.b, who("Crossfade"));
  if (props.duration >= a.duration || props.duration >= b.duration) {
    throw new Error(`${who("Crossfade")}: duration ${sec(props.duration)} s must be shorter than both clips (${sec(a.duration)} s and ${sec(b.duration)} s). Lower duration, or trim less.`);
  }
  const offset = a.duration - props.duration;
  const withAudio = a.hasAudio && b.hasAudio;
  context.outputs.clip.set(await lazyClip(media, "crossfade", {
    op: "xfade", from: [recipeOf(a), recipeOf(b)], audio: withAudio,
    v: `${conform(a.width, a.height, props.fit)},fps=${a.fps},format=yuv420p,settb=AVTB`,
    xfade: `transition=${props.transition}:duration=${sec(props.duration)}:offset=${sec(offset)}`, acrossfade: `d=${sec(props.duration)}`,
  }, shape(a.width, a.height, a.fps, Math.max(1, Math.round((a.duration + b.duration - props.duration) * a.fps)), withAudio)) as never);
}

export async function executeRetime(context: NodeExecutionContext<typeof retimeDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const clip = asClip(context.inputs.clip, who("Retime"));
  const rescale = props.fps > 0 && Math.abs(props.fps - clip.fps) > 0.001;
  if (props.speed === 1 && !rescale) { context.outputs.clip.set(clip as never); return; }
  const fps = rescale ? props.fps : clip.fps;
  context.outputs.clip.set(await lazyClip(media, "retime", { op: "chain", from: recipeOf(clip), v: `setpts=PTS/${props.speed},fps=${fps}`, a: atempoChain(props.speed) },
    shape(clip.width, clip.height, fps, Math.max(1, Math.round((clip.duration / props.speed) * fps)), clip.hasAudio)) as never);
}

export async function executeLoop(context: NodeExecutionContext<typeof loopDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  let clip = asClip(context.inputs.clip, who("Loop"));
  if (props.count <= 1 && !props.pingpong) { context.outputs.clip.set(clip as never); return; }
  clip = await realise(media, who("Loop"), clip);
  if (props.pingpong) {
    const unit = await materialise(media, {
      who: who("Loop"), name: "pingpong", ext: "mp4", dir: VIDEO_CACHE,
      parts: ["pingpong"], sources: [clip.path],
      build: (target) => ["-i", clip.path, "-filter_complex", "[0:v]split[f][r];[r]reverse[b];[f][b]concat=n=2:v=1:a=0[v]", "-map", "[v]", ...tail(false), target],
    });
    clip = await describeClip(media, who("Loop"), unit.out);
  }
  if (props.count > 1) {
    const { out } = await materialise(media, {
      who: who("Loop"), name: "loop", ext: "mp4", dir: VIDEO_CACHE,
      parts: [props.count], sources: [clip.path],
      build: (target) => ["-stream_loop", String(props.count - 1), "-i", clip.path, ...tail(clip.hasAudio), target],
    });
    clip = await describeClip(media, who("Loop"), out);
  }
  context.outputs.clip.set(clip as never);
}

export async function executeGif(context: NodeExecutionContext<typeof gifDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!context.inputs.clip) return;
  const clip = await realise(media, who("Gif"), asClip(context.inputs.clip, who("Gif")));
  const filters = `[0:v]fps=${props.fps},scale=${props.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${props.colors}:stats_mode=diff[p];[b][p]paletteuse=dither=${props.dither}`;
  const args = (target: string) => ["-i", clip.path, "-filter_complex", filters, "-loop", props.loop === 0 ? "0" : String(props.loop), target];
  let file: string;
  if (props.out.trim()) {
    file = props.out.trim();
    await ensureFolderOf(media, who("Gif"), file);
    await runFfmpeg(media, who("Gif"), args(file), file);
  } else {
    file = (await materialise(media, { who: who("Gif"), name: "gif", ext: "gif", dir: VIDEO_CACHE, parts: [props.fps, props.width, props.colors, props.dither, props.loop], sources: [clip.path], build: args })).out;
  }
  const stat = await media.capabilities.files.stat(file, { signal: media.signal }).catch(() => null);
  context.outputs.file.set(file);
  context.outputs.report.set({ file, width: props.width, fps: props.fps, colors: props.colors, bytes: stat?.size ?? null } as never);
}

/**
 * The `cascade` call PerFrame makes: `render` (frames across worker processes,
 * no video; the files are named exactly as `run --frames` names them) or, when
 * a node cannot be rendered in parallel, the single-process `run --frames`.
 */
function perFrameArgs(graph: string, range: string, folder: string, node: string, parallel: boolean): string[] {
  return parallel
    ? ["render", graph, "--frames", range, "--out", folder, "--no-video", ...(node ? ["--node", node] : [])]
    : ["run", graph, "--frames", range, "--out", folder, ...(node ? ["--out-node", node] : [])];
}

export async function executePerFrame(context: NodeExecutionContext<typeof perFrameDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!context.inputs.clip || !props.graph.trim()) return;
  const clip = await realise(media, who("PerFrame"), asClip(context.inputs.clip, who("PerFrame")));
  const last = props.end > 0 ? Math.min(props.end, clip.frames) : clip.frames;
  if (props.start >= last) throw new Error(`${who("PerFrame")}: first frame ${props.start} is not before the end (${last}).`);
  const folder = props.folder.replace(/\/+$/, "");
  const node = props.node.trim();
  const range = `${props.start}-${last - 1}`;
  const attempt = async (args: string[]): Promise<void> => {
    const result = await media.capabilities.shell.run("cascade", args, { timeout: 6 * 60 * 60_000, signal: media.signal });
    if (result.code !== 0) throw new Error(`${result.stderr}\n${result.stdout}`.trim().split("\n").slice(-4).join(" | "));
  };
  try {
    try {
      await attempt(perFrameArgs(props.graph, range, folder, node, true));
    } catch (error) {
      // A node that writes every frame to one fixed file cannot be rendered in parallel: do it in one process.
      if (!/Cannot render in parallel/.test(error instanceof Error ? error.message : String(error))) throw error;
      await attempt(perFrameArgs(props.graph, range, folder, node, false));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isCommandRefused(message)) {
      throw new Error(`${who("PerFrame")}: ${message}. Add "cascade": "cascade" under "commands" in cascade.json.`);
    }
    throw new Error(`${who("PerFrame")}: rendering ${props.graph} over ${range} failed: ${message}`);
  }
  const names = await media.capabilities.files.list(folder, { signal: media.signal });
  // files.list returns bare names: put the folder back so ffmpeg and the fingerprint find them.
  const frames = names.filter((name) => /\.\d+\.png$/.test(name)).sort().map((name) => `${folder}/${name.split("/").pop()}`);
  if (!frames.length) throw new Error(`${who("PerFrame")}: ${props.graph} wrote no numbered frames to ${folder}. Name the image node to render in "node".`);
  const match = /^(.*)\.(\d+)\.png$/.exec(frames[0]!)!;
  const pattern = `${match[1]}.%0${match[2]!.length}d.png`;
  const { out } = await materialise(media, {
    who: who("PerFrame"), name: "perframe", ext: "mp4", dir: VIDEO_CACHE,
    parts: [pattern, clip.fps, frames.length, props.graph, node, "bt709"], sources: [frames[0]!, frames[frames.length - 1]!, props.graph],
    build: (target) => ["-framerate", String(clip.fps), "-start_number", match[2]!, "-i", pattern, "-an", "-vf", rgbToFilm("yuv420p"), ...tail(false), target],
  });
  context.outputs.clip.set(await describeClip(media, who("PerFrame"), out) as never);
  context.outputs.report.set({ graph: props.graph, node, frames: frames.length, fps: clip.fps, folder } as never);
}
