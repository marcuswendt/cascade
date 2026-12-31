import type { NodeDefinition } from "@cascade/contracts";

/**
 * `cascade.audio.*`: sound for clips. Optional library: a project turns it on
 * with `"libraries": ["audio"]` in cascade.json and lists `ffmpeg` and
 * `ffprobe` under `commands`. Every node passes a track (`{ kind:
 * "audio.track", path, duration, channels, sampleRate }`, a 48 kHz WAV in
 * `.cascade-cache/audio/`) to the next, so a chain of edits is a chain of cached
 * files. `cascade.audio.Mux` lays a track under a `cascade.video` clip.
 */

export const sourceDefinition = {
  apiVersion: 1,
  label: "Audio Source",
  category: "load",
  tags: ["audio", "sound", "music", "load", "source", "wav", "mp3", "test tone", "sine", "silence", "bed", "soundtrack", "trim audio", "open"],
  description:
    "Load an audio file (or the sound of a video), or make a test tone or silence, as a track. Optionally cut a range and set the gain. A tone or silence needs a duration: it is the quick bed for a draft cut.",
  icon: "Music",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: {},
  outputs: {
    track: { kind: "data", type: "object", description: "The audio track for Fade, Mix, Loudness or Mux." },
    info: { kind: "data", type: "object", description: "duration (s), channels, sampleRate, path." },
  },
  props: {
    source: {
      type: "string", default: "file", control: "select", label: "Source", description: "Where the sound comes from.",
      options: [
        { value: "file", label: "File (audio or video)" },
        { value: "tone", label: "Test tone (sine)" },
        { value: "silence", label: "Silence" },
      ],
    },
    file: { type: "string", default: "", label: "File", description: "Project path of an audio file, or a video whose sound is used. Used when Source is File." },
    start: { type: "float", default: 0, min: 0, label: "Start (s)", description: "Seconds into the file to start." },
    end: { type: "float", default: 0, min: 0, label: "End (s)", description: "Seconds to stop at. 0 plays to the end." },
    gain: { type: "float", default: 0, min: -60, max: 24, step: 0.5, label: "Gain (dB)", description: "Volume change in decibels. 0 leaves it as it is." },
    frequency: { type: "float", default: 440, min: 20, max: 20000, label: "Tone pitch (Hz)", description: "Pitch of the test tone." },
    duration: { type: "float", default: 5, min: 0.1, max: 3600, label: "Length (s)", description: "Seconds of tone or silence." },
  },
} as const satisfies NodeDefinition;

export const mixDefinition = {
  apiVersion: 1,
  label: "Audio Mix",
  category: "data",
  tags: ["audio", "mix", "mixer", "layer", "overlay", "bed", "music under voice", "combine tracks", "sum", "duck"],
  description:
    "Play tracks together, each with its own gain and delay (a music bed under a voice, a sound on a cut). The length is the longest track, or the first.",
  icon: "Music",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { tracks: { kind: "data", type: "object", variadic: true, description: "Tracks to play together." } },
  outputs: { track: { kind: "data", type: "object", description: "The mixed track." } },
  props: {
    gains: { type: "string", default: "", label: "Gains (dB)", description: "Comma-separated decibels, one per track in order, such as 0,-12. Missing entries are 0." },
    delays: { type: "string", default: "", label: "Delays (s)", description: "Comma-separated seconds to hold each track back, such as 0,1.5. Missing entries are 0." },
    length: {
      type: "string", default: "longest", control: "select", label: "Length", description: "How long the mix runs.",
      options: [{ value: "longest", label: "Longest track" }, { value: "first", label: "First track" }],
    },
  },
} as const satisfies NodeDefinition;

export const fadeDefinition = {
  apiVersion: 1,
  label: "Audio Fade",
  category: "data",
  tags: ["audio", "fade", "fade in", "fade out", "ramp", "swell", "end the sound", "volume envelope"],
  description: "Fade a track in at the start and out at the end, by seconds.",
  icon: "Music",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { track: { kind: "data", type: "object", description: "The track to fade." } },
  outputs: { track: { kind: "data", type: "object", description: "The faded track." } },
  props: {
    fadeIn: { type: "float", default: 0.5, min: 0, max: 600, step: 0.05, label: "Fade in (s)", description: "Seconds to rise from silence. 0 starts at full volume." },
    fadeOut: { type: "float", default: 1, min: 0, max: 600, step: 0.05, label: "Fade out (s)", description: "Seconds to fall to silence at the end. 0 stops at full volume." },
    curve: {
      type: "string", default: "tri", control: "select", label: "Curve", description: "The shape of the fade.",
      options: [{ value: "tri", label: "Linear" }, { value: "qsin", label: "Quarter sine" }, { value: "exp", label: "Exponential" }, { value: "log", label: "Logarithmic" }],
    },
  },
} as const satisfies NodeDefinition;

export const loudnessDefinition = {
  apiVersion: 1,
  label: "Audio Loudness",
  category: "data",
  tags: ["audio", "loudness", "ebu r128", "lufs", "normalise", "normalize", "level", "true peak", "broadcast", "social loudness", "-14 lufs", "-16 lufs", "louder", "quieter", "volume"],
  description:
    "Set a track's loudness to a target in LUFS (EBU R128, two passes: measure then apply), with a true-peak ceiling. -16 LUFS suits social video and -23 broadcast. Reports the loudness before and after.",
  icon: "Music",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { track: { kind: "data", type: "object", description: "The track to level." } },
  outputs: {
    track: { kind: "data", type: "object", description: "The levelled track." },
    report: { kind: "data", type: "object", description: "inputLufs, outputLufs, truePeak, targetLufs." },
  },
  props: {
    target: { type: "float", default: -16, min: -40, max: 0, step: 0.5, label: "Target (LUFS)", description: "Integrated loudness to reach: -16 social, -14 streaming, -23 broadcast." },
    truePeak: { type: "float", default: -1.5, min: -9, max: 0, step: 0.1, label: "True peak (dBTP)", description: "The loudest peak allowed after levelling." },
    range: { type: "float", default: 11, min: 1, max: 50, label: "Loudness range (LU)", description: "Target spread between quiet and loud parts." },
  },
} as const satisfies NodeDefinition;

export const muxDefinition = {
  apiVersion: 1,
  label: "Audio Mux",
  category: "video",
  tags: ["audio", "mux", "add audio to video", "soundtrack", "put sound on a clip", "music on video", "replace audio", "attach audio"],
  description:
    "Lay an audio track under a clip, replacing the clip's own sound (or keep it and mix both). The result is as long as the clip: a longer track is cut, a shorter one ends in silence.",
  icon: "Film",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: {
    clip: { kind: "data", type: "object", description: "The video from a cascade.video node." },
    track: { kind: "data", type: "object", description: "The audio from a cascade.audio node." },
  },
  outputs: { clip: { kind: "data", type: "object", description: "The clip with the track on it." } },
  props: {
    keepOriginal: { type: "bool", default: false, label: "Keep clip sound", description: "Mix the clip's own sound with the track instead of replacing it." },
    offset: { type: "float", default: 0, min: 0, max: 3600, step: 0.05, label: "Offset (s)", description: "Seconds to start the track after the clip begins." },
  },
} as const satisfies NodeDefinition;
