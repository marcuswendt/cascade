import type { NodeExecutionContext } from "@cascade/contracts";

import type { fadeDefinition, loudnessDefinition, mixDefinition, muxDefinition, sourceDefinition } from "./definitions.js";
import {
  AUDIO_CACHE,
  INTERMEDIATE_AUDIO,
  VIDEO_CACHE,
  asClip,
  asTrack,
  bytesToText,
  describeClip,
  materialise,
  probe,
  runTool,
  safe,
  textToBytes,
  type MediaContext,
  type Track,
} from "../video/ffmpeg.js";
import { realise } from "../video/fuse.js";

const who = (name: string): string => `cascade.audio.${name}`;
const sec = (value: number): string => (Math.round(value * 1000) / 1000).toFixed(3);
const STEREO = "aresample=48000,aformat=channel_layouts=stereo";
/** Lossless between nodes, deterministic, no metadata. */
const WAV = ["-vn", "-map_metadata", "-1", "-c:a", "pcm_s16le", "-ar", "48000", "-fflags", "+bitexact", "-flags:a", "+bitexact"] as const;

async function describeTrack(media: MediaContext, name: string, path: string): Promise<Track> {
  const { track } = await probe(media, who(name), path);
  if (!track) throw new Error(`${who(name)}: ${path} has no audio stream`);
  return track;
}

/** "0,-12" -> [0, -12]; entries that are not numbers are an error that says so. */
function numberList(name: string, prop: string, text: string): number[] {
  if (!text.trim()) return [];
  return text.split(",").map((part) => {
    const value = Number(part.trim());
    if (!Number.isFinite(value)) throw new Error(`${who(name)}: ${prop} "${text}" must be numbers separated by commas, such as 0,-12.`);
    return value;
  });
}

export async function executeSource(context: NodeExecutionContext<typeof sourceDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const gain = props.gain !== 0 ? `,volume=${props.gain}dB` : "";
  let out: string;
  if (props.source === "tone" || props.source === "silence") {
    const generator = props.source === "tone"
      ? `sine=frequency=${props.frequency}:duration=${sec(props.duration)}:sample_rate=48000`
      : `anullsrc=r=48000:cl=stereo`;
    ({ out } = await materialise(media, {
      who: who("Source"), name: props.source, ext: "wav", dir: AUDIO_CACHE,
      parts: [props.source, props.frequency, props.duration, props.gain], sources: [],
      build: (target) => ["-f", "lavfi", "-i", generator, "-af", `${STEREO}${gain}`, "-t", sec(props.duration), ...WAV, target],
    }));
  } else {
    const file = props.file.trim();
    if (!file) return;
    if (props.end > 0 && props.end <= props.start) throw new Error(`${who("Source")}: end (${sec(props.end)} s) must be after start (${sec(props.start)} s); 0 means to the end.`);
    const cut = props.start > 0 || props.end > 0
      ? `atrim=start=${sec(props.start)}${props.end > 0 ? `:end=${sec(props.end)}` : ""},asetpts=PTS-STARTPTS,`
      : "";
    ({ out } = await materialise(media, {
      who: who("Source"), name: `source-${safe(file.split("/").pop() ?? "audio")}`, ext: "wav", dir: AUDIO_CACHE,
      parts: [props.start, props.end, props.gain], sources: [file],
      build: (target) => ["-i", file, "-af", `${cut}${STEREO}${gain}`, ...WAV, target],
    }));
  }
  const track = await describeTrack(media, "Source", out);
  context.outputs.track.set(track as never);
  context.outputs.info.set({ ...track } as never);
}

export async function executeMix(context: NodeExecutionContext<typeof mixDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  const tracks = (context.inputs.tracks as unknown[]).filter((value) => value !== undefined && value !== null).map((value) => asTrack(value, who("Mix")));
  if (!tracks.length) return;
  const gains = numberList("Mix", "gains", props.gains);
  const delays = numberList("Mix", "delays", props.delays);
  const prep = tracks.map((_, index) => {
    const delay = Math.round((delays[index] ?? 0) * 1000);
    const parts = [STEREO, ...(gains[index] ? [`volume=${gains[index]}dB`] : []), ...(delay > 0 ? [`adelay=${delay}|${delay}`] : [])];
    return `[${index}:a]${parts.join(",")}[a${index}]`;
  });
  const graph = `${prep.join(";")};${tracks.map((_, index) => `[a${index}]`).join("")}amix=inputs=${tracks.length}:duration=${props.length === "first" ? "first" : "longest"}:normalize=0[m]`;
  const { out } = await materialise(media, {
    who: who("Mix"), name: "mix", ext: "wav", dir: AUDIO_CACHE,
    parts: [props.gains, props.delays, props.length], sources: tracks.map((track) => track.path),
    build: (target) => [...tracks.flatMap((track) => ["-i", track.path]), "-filter_complex", graph, "-map", "[m]", ...WAV, target],
  });
  context.outputs.track.set(await describeTrack(media, "Mix", out) as never);
}

export async function executeFade(context: NodeExecutionContext<typeof fadeDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!context.inputs.track) return;
  const track = asTrack(context.inputs.track, who("Fade"));
  if (props.fadeIn === 0 && props.fadeOut === 0) { context.outputs.track.set(track as never); return; }
  if (props.fadeIn + props.fadeOut > track.duration + 1e-3) {
    throw new Error(`${who("Fade")}: fade in (${sec(props.fadeIn)} s) plus fade out (${sec(props.fadeOut)} s) is longer than the track (${sec(track.duration)} s). Shorten a fade.`);
  }
  const filters = [
    ...(props.fadeIn > 0 ? [`afade=t=in:st=0:d=${sec(props.fadeIn)}:curve=${props.curve}`] : []),
    ...(props.fadeOut > 0 ? [`afade=t=out:st=${sec(track.duration - props.fadeOut)}:d=${sec(props.fadeOut)}:curve=${props.curve}`] : []),
  ].join(",");
  const { out } = await materialise(media, {
    who: who("Fade"), name: "fade", ext: "wav", dir: AUDIO_CACHE,
    parts: [props.fadeIn, props.fadeOut, props.curve], sources: [track.path],
    build: (target) => ["-i", track.path, "-af", filters, ...WAV, target],
  });
  context.outputs.track.set(await describeTrack(media, "Fade", out) as never);
}

interface Measured { input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string }

/** One loudnorm analysis pass: the JSON ffmpeg prints on stderr. */
async function measure(media: MediaContext, path: string, target: number, truePeak: number, range: number): Promise<Measured> {
  const { stderr } = await runTool(media, who("Loudness"), "ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "info", "-i", path, "-af", `loudnorm=I=${target}:TP=${truePeak}:LRA=${range}:print_format=json`, "-f", "null", "-",
  ]);
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`${who("Loudness")}: ffmpeg gave no loudness measurement for ${path}. Is the track silent or empty?`);
  return JSON.parse(stderr.slice(start, end + 1)) as Measured;
}

export async function executeLoudness(context: NodeExecutionContext<typeof loudnessDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!context.inputs.track) return;
  const track = asTrack(context.inputs.track, who("Loudness"));
  let before: Measured | undefined;
  const { out, cached } = await materialise(media, {
    who: who("Loudness"), name: "loudness", ext: "wav", dir: AUDIO_CACHE,
    parts: [props.target, props.truePeak, props.range], sources: [track.path],
    build: async (target) => {
      before = await measure(media, track.path, props.target, props.truePeak, props.range);
      if (!Number.isFinite(Number(before.input_i))) throw new Error(`${who("Loudness")}: ${track.path} is silent, so there is no loudness to set. Check the track upstream.`);
      const apply = `loudnorm=I=${props.target}:TP=${props.truePeak}:LRA=${props.range}:measured_I=${before.input_i}:measured_TP=${before.input_tp}:measured_LRA=${before.input_lra}:measured_thresh=${before.input_thresh}:offset=${before.target_offset}:linear=true,aresample=48000`;
      return ["-i", track.path, "-af", apply, ...WAV, target];
    },
  });
  // The two measurements are kept beside the wav, so a cached cook runs no analysis pass.
  const sidecar = `${out}.measure.json`;
  let kept: { before: Measured; after: Measured } | null = null;
  if (cached) {
    try { kept = JSON.parse(bytesToText(await media.capabilities.files.read(sidecar, { signal: media.signal }))); } catch { kept = null; }
  }
  if (!kept) {
    kept = {
      before: before ?? await measure(media, track.path, props.target, props.truePeak, props.range),
      after: await measure(media, out, props.target, props.truePeak, props.range),
    };
    await media.capabilities.files.write(sidecar, textToBytes(JSON.stringify(kept)), { signal: media.signal });
  }
  const { after } = kept;
  before = kept.before;
  context.outputs.track.set(await describeTrack(media, "Loudness", out) as never);
  context.outputs.report.set({
    targetLufs: props.target, inputLufs: Number(before.input_i), outputLufs: Number(after.input_i),
    inputTruePeak: Number(before.input_tp), outputTruePeak: Number(after.input_tp), file: out,
  } as never);
}

export async function executeMux(context: NodeExecutionContext<typeof muxDefinition>): Promise<void> {
  const { props } = context;
  const media = context as unknown as MediaContext;
  if (!context.inputs.clip) return;
  const wired = asClip(context.inputs.clip, who("Mux"));
  if (!context.inputs.track) { context.outputs.clip.set(wired as never); return; }
  const clip = await realise(media, who("Mux"), wired);
  const track = asTrack(context.inputs.track, who("Mux"));
  const delay = Math.round(props.offset * 1000);
  const bed = `[1:a]${STEREO}${delay > 0 ? `,adelay=${delay}|${delay}` : ""},apad[t]`;
  const keep = props.keepOriginal && clip.hasAudio;
  const graph = keep ? `${bed};[0:a]${STEREO}[o];[o][t]amix=inputs=2:duration=first:normalize=0[a]` : bed;
  const { out } = await materialise(media, {
    who: who("Mux"), name: "mux", ext: "mp4", dir: VIDEO_CACHE,
    parts: [keep, props.offset, clip.duration], sources: [clip.path, track.path],
    build: (target) => [
      "-i", clip.path, "-i", track.path, "-filter_complex", graph, "-map", "0:v:0", "-map", keep ? "[a]" : "[t]",
      "-c:v", "copy", ...INTERMEDIATE_AUDIO, "-t", sec(clip.duration), "-movflags", "+faststart", target,
    ],
  });
  context.outputs.clip.set(await describeClip(media, who("Mux"), out) as never);
}
