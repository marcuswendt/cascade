import type { NodeExecutionContext } from "@cascade/contracts";

import type { encodeDefinition } from "./definitions.js";
import {
  VIDEO_CACHE,
  artefactPath,
  asTrack,
  contentKey,
  bytesToText,
  textToBytes,
  conform,
  describeClip,
  ensureFolderOf,
  fingerprint,
  hashText,
  pathOf,
  runFfmpeg,
  type Clip,
  type MediaContext,
  type Recipe,
} from "../media.js";
import { TO_BT709, rgbToFilm } from "./colour.js";
import { checkFrames, checkPattern } from "./frameGaps.js";
import { compile, leaves, mapLabel } from "./fuse.js";

const WHO = "cascade.video.Encode";

interface Preset {
  readonly ext: "mp4" | "mov";
  readonly codec: string;
  /** Size the preset forces when the node's own size is 0. */
  readonly size?: readonly [number, number];
  readonly pixels: "yuv420p" | "yuva444p10le" | "ayuv"; // what the encoder is fed; the last two keep alpha
}

const PRESETS: Readonly<Record<string, Preset>> = {
  "social-4x5": { ext: "mp4", codec: "h264", size: [1080, 1350], pixels: "yuv420p" },
  h264: { ext: "mp4", codec: "h264", pixels: "yuv420p" },
  prores4444: { ext: "mov", codec: "prores_ks", pixels: "yuva444p10le" },
  "hevc-alpha": { ext: "mov", codec: "hevc_videotoolbox", pixels: "ayuv" },
  preview: { ext: "mp4", codec: "h264_videotoolbox", pixels: "yuv420p" },
};

/** The `preview` preset on a machine with no VideoToolbox: the default H.264 settings. */
const SOFTWARE_FALLBACK = "h264";

/** The codec arguments of a preset; `crf` 0 means the preset's own 18. */
function codecArgs(name: string, crf: number, withAudio: boolean): string[] {
  const quality = crf > 0 ? crf : 18;
  switch (name) {
    case "prores4444":
      return ["-c:v", "prores_ks", "-profile:v", "4", "-vendor", "apl0", "-pix_fmt", "yuva444p10le", ...(withAudio ? ["-c:a", "pcm_s16le"] : ["-an"])];
    case "hevc-alpha":
      return ["-c:v", "hevc_videotoolbox", "-allow_sw", "1", "-alpha_quality", "0.75", "-q:v", String(Math.max(1, Math.min(100, 100 - quality * 2))), "-tag:v", "hvc1", "-pix_fmt", "ayuv", ...(withAudio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"])];
    case "preview":
      return ["-c:v", "h264_videotoolbox", "-allow_sw", "1", "-q:v", String(Math.max(1, Math.min(100, 100 - quality * 2))), "-pix_fmt", "yuv420p", "-movflags", "+faststart", ...(withAudio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"])];
    default:
      return ["-c:v", "libx264", "-preset", "medium", "-crf", String(quality), "-pix_fmt", "yuv420p", "-movflags", "+faststart", ...(withAudio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"])];
  }
}

/** Frame paths as the concat demuxer reads them: relative to the list file, which sits two folders under the project root. */
const fromListFile = (path: string): string => (path.startsWith("/") ? path : `../../${path}`);

export async function executeEncode(context: NodeExecutionContext<typeof encodeDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!props.enabled) return;
  const preset = PRESETS[props.preset];
  if (!preset) throw new Error(`${WHO}: unknown preset "${props.preset}". Use one of ${Object.keys(PRESETS).join(", ")}.`);

  const wiredClip = context.inputs.clip as unknown;
  const wiredPaths = (context.inputs.frames as unknown[] | undefined)?.map((value) => pathOf(value)) ?? [];
  const wiredFrames = wiredPaths.filter((value): value is string => Boolean(value));
  if (wiredPaths.length > 0 && wiredFrames.length === 0) {
    throw new Error(`${WHO}: the wired frames carry no file path. Write them first (cascade.image.Folder or a render with --out) and wire that list, or set "pattern".`);
  }
  const audio = context.inputs.audio ? asTrack(context.inputs.audio, WHO) : null;

  // What the picture comes from, as ffmpeg input arguments, and what we know of it.
  let input: string[];
  let sources: string[];
  let source: Clip | null = null;
  let recipe: Recipe | null = null;
  let sourceFps = props.fps > 0 ? props.fps : 25;
  let duration = 0;
  let hasOwnAudio = false;
  let frameCount = 0;
  let listFile = "";
  let listText = "";
  if (wiredClip) {
    source = wiredClip as Clip;
    if (source.kind !== "video.clip") throw new Error(`${WHO}: "clip" must come from a cascade.video node (Source, Trim, Concat, Crossfade, Retime, Loop, PerFrame).`);
    recipe = source.recipe ?? null;
    input = recipe ? [] : ["-i", source.path]; sources = recipe ? leaves(recipe) : [source.path];
    sourceFps = props.fps > 0 ? props.fps : source.fps; duration = source.duration; hasOwnAudio = source.hasAudio;
  } else if (wiredFrames.length) {
    const strict = await checkFrames(media, WHO, wiredPaths) ? [] : ["-xerror"];
    frameCount = wiredFrames.length;
    sourceFps = props.fps > 0 ? props.fps : 25;
    duration = frameCount / sourceFps;
    const step = (1 / sourceFps).toFixed(6);
    listText = wiredFrames.map((path) => `file '${fromListFile(path).replace(/'/g, "'\\''")}'\nduration ${step}`).join("\n") + `\nfile '${fromListFile(wiredFrames[wiredFrames.length - 1]!).replace(/'/g, "'\\''")}'\n`;
    listFile = artefactPath(VIDEO_CACHE, "frames", hashText(listText), "txt");
    input = [...strict, "-f", "concat", "-safe", "0", "-i", listFile];
    sources = [wiredFrames[0]!, wiredFrames[wiredFrames.length - 1]!];
  } else if (props.pattern.trim()) {
    await checkPattern(media, WHO, props.pattern.trim(), props.startNumber);
    sourceFps = props.fps > 0 ? props.fps : 25;
    input = ["-framerate", String(sourceFps), "-start_number", String(props.startNumber), "-i", props.pattern.trim()];
    sources = [props.pattern.trim().replace(/%0?\d*d/, String(props.startNumber).padStart(4, "0"))];
  } else if (props.file.trim()) {
    const file = props.file.trim();
    source = await describeClip(media, WHO, file);
    input = ["-i", file]; sources = [file];
    sourceFps = props.fps > 0 ? props.fps : source.fps; duration = source.duration; hasOwnAudio = source.hasAudio;
  } else {
    return;
  }

  // Size: the node's own, then the preset's, then the source's (padded even).
  const [propW = 0, propH = 0] = props.size;
  let target: readonly [number, number] | null = null;
  if (propW > 0 && propH > 0) target = [propW, propH];
  else if (props.width > 0 && source) target = [props.width, Math.round((source.height * props.width) / source.width)];
  else if (preset.size) target = preset.size;
  const filters: string[] = [];
  if (target) {
    const [w, h] = props.preview ? [Math.round(target[0] / 2), Math.round(target[1] / 2)] : target;
    filters.push(conform(w, h, props.fit));
  } else if (props.width > 0) {
    filters.push(`scale=${Math.round(props.width / 2) * 2}:-2:flags=lanczos`);
  } else if (props.preview) {
    filters.push("scale=trunc(iw/4)*2:trunc(ih/4)*2");
  } else {
    filters.push("pad=ceil(iw/2)*2:ceil(ih/2)*2");
  }
  // Rendered frames and films stored as RGB become BT.709. A film that is YUV already keeps its pixels and its tags, or its lack of them.
  const rgb = !source || (await Promise.all(sources.map((path) => describeClip(media, WHO, path)))).every((clip) => clip.rgb);
  if (rgb) filters.push(rgbToFilm(preset.pixels));
  else if (preset.pixels !== "yuv420p") filters.push(`${preset.pixels === "ayuv" ? `${TO_BT709},` : ""}format=${preset.pixels}`);
  const crf = props.preview ? 30 : props.crf;
  const withAudio = Boolean(audio) || hasOwnAudio;

  const out = props.out.trim()
    ? props.out.trim().replace(/\.(mp4|mov|m4v)$/i, "") + `.${preset.ext}`
    : artefactPath(VIDEO_CACHE, "encode", contentKey(props.preset, sources, props.size, props.width, props.fit, crf, props.preview, sourceFps, audio?.path ?? null, ...(recipe ? [recipe] : [])), preset.ext);

  const prints = await Promise.all([...sources, ...(audio ? [audio.path] : [])].map((path) => fingerprint(media, path)));
  const key = contentKey(props.preset, filters, crf, sourceFps, withAudio, prints, props.startNumber, listText ? hashText(listText) : null, ...(recipe ? [recipe] : []));
  const stamp = artefactPath(VIDEO_CACHE, "encode", hashText(out), "key");
  const { files, } = media.capabilities;
  const stampBytes = await files.read(stamp, { signal: media.signal }).catch(() => null);
  const current = stampBytes ? bytesToText(stampBytes) === key : false;
  const written = await files.stat(out, { signal: media.signal }).catch(() => null);
  let skipped = false;

  if (current && written && !props.overwrite) {
    skipped = true;
  } else {
    await ensureFolderOf(media, WHO, out);
    if (listFile) await files.write(listFile, textToBytes(listText), { signal: media.signal });
    // A lazy clip is its whole edit as one graph, with this encode's filters at the end.
    const graph = recipe ? await compile(media, recipe) : null;
    const audioInput = audio ? ["-i", audio.path] : [];
    const own = graph ? (graph.audio ? mapLabel(graph.audio) : "") : "0:a:0";
    const maps = graph
      ? ["-map", "[out]", ...(audio ? ["-map", `${graph.inputs.length}:a:0`] : hasOwnAudio && own ? ["-map", own] : [])]
      : audio ? ["-map", "0:v:0", "-map", "1:a:0"] : hasOwnAudio ? ["-map", "0:v:0", "-map", "0:a:0"] : ["-map", "0:v:0"];
    const picture = graph
      ? ["-filter_complex", `${graph.filters};[${graph.video}]${filters.join(",")}[out]`]
      : ["-vf", filters.join(",")];
    const cap = duration > 0 ? ["-t", duration.toFixed(3)] : [];
    const encode = (name: string) => runFfmpeg(media, WHO, [
      ...(graph ? graph.inputs.flatMap((path) => ["-i", path]) : input), ...audioInput, ...maps,
      ...picture, "-r", String(sourceFps), ...codecArgs(name, crf, withAudio), ...cap, out,
    ], out);
    try {
      await encode(props.preset);
    } catch (error) {
      if (props.preset !== "preview" || !/h264_videotoolbox|Unknown encoder|Encoder not found/i.test(error instanceof Error ? error.message : String(error))) throw error;
      await encode(SOFTWARE_FALLBACK);
    }
    await files.write(stamp, textToBytes(key), { signal: media.signal });
  }

  const clip = await describeClip(media, WHO, out);
  const stat = await files.stat(out, { signal: media.signal }).catch(() => null);
  context.outputs.file.set(out);
  context.outputs.report.set({
    file: out, preset: props.preset, codec: preset.codec, width: clip.width, height: clip.height, fps: clip.fps,
    frames: clip.frames || frameCount, duration: clip.duration, bytes: stat?.size ?? null, skipped,
  } as never);
}
