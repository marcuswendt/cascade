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
  INTERMEDIATE_AUDIO,
  INTERMEDIATE_VIDEO,
  VIDEO_CACHE,
  asClip,
  atempoChain,
  conform,
  describeClip,
  ensureFolderOf,
  fingerprint,
  hashText,
  mapLimit,
  materialise,
  pathOf,
  probe,
  runTool,
  safe,
  type Clip,
  type MediaContext,
} from "./ffmpeg.js";

/** Seconds as ffmpeg wants them: millisecond precision, no exponent. */
const sec = (value: number): string => (Math.round(value * 1000) / 1000).toFixed(3);

/** How many frame seeks run at once. */
const SEEK_PARALLEL = 4;

const who = (name: string): string => `cascade.video.${name}`;

/** Intermediate encode arguments for a clip that has (or has not) audio kept. */
function tail(withAudio: boolean): string[] {
  return withAudio ? [...INTERMEDIATE_VIDEO, ...INTERMEDIATE_AUDIO] : [...INTERMEDIATE_VIDEO, "-an"];
}

/** The `-vf` and `-af` for cutting a range out of a clip: frame-exact for frames, by time otherwise. */
function cutFilters(clip: Clip, start: number, end: number, unit: "seconds" | "frames"): { v: string; a: string } {
  const startSeconds = unit === "frames" ? start / clip.fps : start;
  const endSeconds = unit === "frames" ? end / clip.fps : end;
  const v = unit === "frames"
    ? `trim=start_frame=${Math.round(start)}${end > 0 ? `:end_frame=${Math.round(end)}` : ""},setpts=PTS-STARTPTS`
    : `trim=start=${sec(start)}${end > 0 ? `:end=${sec(end)}` : ""},setpts=PTS-STARTPTS`;
  const a = `atrim=start=${sec(startSeconds)}${end > 0 ? `:end=${sec(endSeconds)}` : ""},asetpts=PTS-STARTPTS`;
  return { v, a };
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
    const withAudio = original.hasAudio;
    const { out } = await materialise(media, {
      who: who("Source"), name: `source-${safe(file.split("/").pop() ?? "clip")}`, ext: "mp4", dir: VIDEO_CACHE,
      parts: [props.start, props.end, props.fps, outW, outH, props.fit, resize], sources: [file],
      build: (target) => ["-i", file, "-vf", video, ...(withAudio ? ["-af", cut.a] : []), ...tail(withAudio), target],
    });
    clip = await describeClip(media, who("Source"), out);
  }
  context.outputs.clip.set(clip as never);
  context.outputs.info.set({ ...clip } as never);
  context.outputs.frames.set(props.extractFrames ? await extractFrames(media, clip) : []);
}

/** Every frame of a clip as numbered PNGs in the cache; the list of paths. */
async function extractFrames(media: MediaContext, clip: Clip): Promise<string[]> {
  const key = hashText(JSON.stringify([clip.path, await fingerprint(media, clip.path)]));
  const dir = `${VIDEO_CACHE}/frames-${key}`;
  const first = `${dir}/f00000.png`;
  const paths = Array.from({ length: clip.frames }, (_, index) => `${dir}/f${String(index).padStart(5, "0")}.png`);
  if (await media.capabilities.files.stat(first, { signal: media.signal })) return paths;
  await media.capabilities.files.write(`${dir}/.keep`, new Uint8Array(), { signal: media.signal });
  await runTool(media, who("Source"), "ffmpeg", ["-nostdin", "-y", "-loglevel", "error", "-i", clip.path, "-start_number", "0", `${dir}/f%05d.png`]);
  return paths;
}

export async function executeFrame(context: NodeExecutionContext<typeof frameDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const wired = context.inputs.clip as unknown;
  const file = pathOf(wired) ?? props.file.trim();
  if (!file) return;
  const clip = wired ? asClip(wired, who("Frame")) : await describeClip(media, who("Frame"), file);
  const index = props.time >= 0 ? Math.floor(props.time * clip.fps + 1e-6) : props.index;
  const clamped = Math.max(0, Math.min(Math.max(clip.frames - 1, 0), index));
  // Seek to the middle of the frame so rounding never lands on its neighbour.
  const at = (clamped + 0.5) / clip.fps;
  const { out } = await materialise(media, {
    who: who("Frame"), name: `frame-${safe(clip.path.split("/").pop() ?? "clip")}-${clamped}`, ext: "png", dir: VIDEO_CACHE,
    parts: [clamped], sources: [clip.path],
    build: (target) => ["-ss", sec(at), "-i", clip.path, "-frames:v", "1", target],
  });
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
  const clip = wired ? asClip(wired, who("Frames")) : await describeClip(media, who("Frames"), file);
  const last = Math.max(0, clip.duration - 0.5 / clip.fps);
  const requested: number[] = [
    ...numberList(props.times).map((entry) => entry.value),
    ...numberList(props.fractions).map((entry) => clip.duration * (entry.percent || entry.value > 1 ? entry.value / 100 : entry.value)),
  ];
  if (requested.length === 0) {
    const count = Math.max(1, props.count);
    for (let index = 0; index < count; index++) requested.push((clip.duration * (index + 0.5)) / count);
  }
  // Seeks are independent processes: four at a time, results kept in request order.
  const frames = await mapLimit(requested, SEEK_PARALLEL, async (wanted) => {
    const seconds = Math.round(Math.min(last, Math.max(0, wanted)) * 1000) / 1000;
    const { out } = await materialise(media, {
      who: who("Frames"), name: `frames-${safe(clip.path.split("/").pop() ?? "clip")}`, ext: "png", dir: VIDEO_CACHE,
      parts: [seconds], sources: [clip.path],
      build: (target) => ["-ss", sec(seconds), "-i", clip.path, "-frames:v", "1", target],
    });
    return { seconds, label: `${Math.round(seconds * 10) / 10}s`, file: out };
  });
  context.outputs.list.set(frames.map((frame) => ({ path: frame.file, label: frame.label, seconds: frame.seconds })) as never);
  context.outputs.labels.set(frames.map((frame) => frame.label).join("\n") as never);
  context.outputs.info.set({ path: clip.path, duration: clip.duration, frames } as never);
}

export async function executeTrim(context: NodeExecutionContext<typeof trimDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const clip = asClip(context.inputs.clip, who("Trim"));
  const unit = props.unit === "frames" ? "frames" : "seconds";
  const startSeconds = unit === "frames" ? props.start / clip.fps : props.start;
  const endSeconds = unit === "frames" ? props.end / clip.fps : props.end;
  checkRange("Trim", clip, startSeconds, endSeconds);
  if (props.start === 0 && props.end === 0) { context.outputs.clip.set(clip as never); return; }
  const cut = cutFilters(clip, props.start, props.end, unit);
  const { out } = await materialise(media, {
    who: who("Trim"), name: "trim", ext: "mp4", dir: VIDEO_CACHE,
    parts: [props.start, props.end, unit], sources: [clip.path],
    build: (target) => ["-i", clip.path, "-vf", cut.v, ...(clip.hasAudio ? ["-af", cut.a] : []), ...tail(clip.hasAudio), target],
  });
  context.outputs.clip.set(await describeClip(media, who("Trim"), out) as never);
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
  const inputs = clips.flatMap((clip) => ["-i", clip.path]);
  const prep = clips.map((_, index) => {
    const video = `[${index}:v]${conform(outW, outH, props.fit)},fps=${fps},format=yuv420p[v${index}]`;
    const audio = withAudio ? `;[${index}:a]aresample=48000,aformat=channel_layouts=stereo[a${index}]` : "";
    return video + audio;
  }).join(";");
  const joined = clips.map((_, index) => `[v${index}]${withAudio ? `[a${index}]` : ""}`).join("");
  const graph = `${prep};${joined}concat=n=${clips.length}:v=1:a=${withAudio ? 1 : 0}[v]${withAudio ? "[a]" : ""}`;
  const { out } = await materialise(media, {
    who: who("Concat"), name: "concat", ext: "mp4", dir: VIDEO_CACHE,
    parts: [outW, outH, fps, props.fit, withAudio], sources: clips.map((clip) => clip.path),
    build: (target) => [...inputs, "-filter_complex", graph, "-map", "[v]", ...(withAudio ? ["-map", "[a]"] : []), ...tail(withAudio), target],
  });
  context.outputs.clip.set(await describeClip(media, who("Concat"), out) as never);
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
  const norm = (index: number, label: string) => `[${index}:v]${conform(a.width, a.height, props.fit)},fps=${a.fps},format=yuv420p,settb=AVTB[${label}]`;
  const graph = [
    norm(0, "va"),
    norm(1, "vb"),
    `[va][vb]xfade=transition=${props.transition}:duration=${sec(props.duration)}:offset=${sec(offset)}[v]`,
    ...(withAudio
      ? ["[0:a]aresample=48000,aformat=channel_layouts=stereo[aa]", "[1:a]aresample=48000,aformat=channel_layouts=stereo[ab]", `[aa][ab]acrossfade=d=${sec(props.duration)}[a]`]
      : []),
  ].join(";");
  const { out } = await materialise(media, {
    who: who("Crossfade"), name: "crossfade", ext: "mp4", dir: VIDEO_CACHE,
    parts: [props.duration, props.transition, props.fit, a.width, a.height, a.fps, withAudio], sources: [a.path, b.path],
    build: (target) => ["-i", a.path, "-i", b.path, "-filter_complex", graph, "-map", "[v]", ...(withAudio ? ["-map", "[a]"] : []), ...tail(withAudio), target],
  });
  context.outputs.clip.set(await describeClip(media, who("Crossfade"), out) as never);
}

export async function executeRetime(context: NodeExecutionContext<typeof retimeDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const clip = asClip(context.inputs.clip, who("Retime"));
  const rescale = props.fps > 0 && Math.abs(props.fps - clip.fps) > 0.001;
  if (props.speed === 1 && !rescale) { context.outputs.clip.set(clip as never); return; }
  const video = [`setpts=PTS/${props.speed}`, ...(rescale ? [`fps=${props.fps}`] : [`fps=${clip.fps}`])].join(",");
  const { out } = await materialise(media, {
    who: who("Retime"), name: "retime", ext: "mp4", dir: VIDEO_CACHE,
    parts: [props.speed, props.fps], sources: [clip.path],
    build: (target) => ["-i", clip.path, "-vf", video, ...(clip.hasAudio ? ["-af", atempoChain(props.speed)] : []), ...tail(clip.hasAudio), target],
  });
  context.outputs.clip.set(await describeClip(media, who("Retime"), out) as never);
}

export async function executeLoop(context: NodeExecutionContext<typeof loopDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  let clip = asClip(context.inputs.clip, who("Loop"));
  if (props.count <= 1 && !props.pingpong) { context.outputs.clip.set(clip as never); return; }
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
  const clip = asClip(context.inputs.clip, who("Gif"));
  const filters = `[0:v]fps=${props.fps},scale=${props.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${props.colors}:stats_mode=diff[p];[b][p]paletteuse=dither=${props.dither}`;
  const args = (target: string) => ["-i", clip.path, "-filter_complex", filters, "-loop", props.loop === 0 ? "0" : String(props.loop), target];
  let file: string;
  if (props.out.trim()) {
    file = props.out.trim();
    await ensureFolderOf(media, who("Gif"), file);
    await runTool(media, who("Gif"), "ffmpeg", ["-nostdin", "-y", "-loglevel", "error", ...args(file)]);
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
  const clip = asClip(context.inputs.clip, who("PerFrame"));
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
    if (/not allowed|not available|COMMAND_NOT_ALLOWED|MISSING_EXECUTABLE/.test(message)) {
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
    parts: [pattern, clip.fps, frames.length, props.graph, node], sources: [frames[0]!, frames[frames.length - 1]!, props.graph],
    build: (target) => ["-framerate", String(clip.fps), "-start_number", match[2]!, "-i", pattern, "-an", ...tail(false), target],
  });
  context.outputs.clip.set(await describeClip(media, who("PerFrame"), out) as never);
  context.outputs.report.set({ graph: props.graph, node, frames: frames.length, fps: clip.fps, folder } as never);
}
