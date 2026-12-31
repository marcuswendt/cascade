import type { NodeDefinition } from "@cascade/contracts";

/**
 * `cascade.video.*`: edit and encode clips. Optional library: a project turns
 * it on with `"libraries": ["video"]` in cascade.json, and lists `ffmpeg` and
 * `ffprobe` under `commands`. Server-run: every node drives ffmpeg through the
 * `shell` capability and passes a clip (an object `{ kind: "video.clip", path,
 * width, height, fps, frames, duration, hasAudio }`) to the next node.
 *
 * Declarations are literal and small; bodies are in `nodes.ts` behind a dynamic
 * import (see `index.ts`).
 */

const fitOptions = [
  { value: "cover", label: "Cover (crop to fill)" },
  { value: "contain", label: "Contain (black bars)" },
  { value: "stretch", label: "Stretch" },
];

export const sourceDefinition = {
  apiVersion: 1,
  label: "Video Source",
  category: "video",
  tags: ["video", "clip", "load", "source", "decode", "mp4", "mov", "frame range", "frames", "fps", "resize", "import", "probe"],
  description:
    "Open a video file as a clip: its size, frame rate, frame count and duration, optionally cut to a frame range, resampled to a frame rate or fitted to a size. Outputs the clip (wire it into Trim, Crossfade, Encode ...), its metadata, and with extractFrames the frames as PNG paths.",
  icon: "Film",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: {},
  outputs: {
    clip: { kind: "data", type: "object", description: "The clip to wire into the next video node." },
    info: { kind: "data", type: "object", description: "width, height, fps, frames, duration (seconds), hasAudio, path." },
    frames: { kind: "data", type: "array", description: "Project paths of the frame PNGs, in order; empty unless extractFrames is on." },
  },
  props: {
    file: { type: "string", default: "", label: "File", description: "Project path of the video (mp4, mov, webm ...). Empty does nothing.", file: true },
    start: { type: "int", default: 0, min: 0, label: "First frame", description: "First frame to keep, counting from 0." },
    end: { type: "int", default: 0, min: 0, label: "End frame", description: "Frame to stop before. 0 keeps everything to the end." },
    fps: { type: "float", default: 0, min: 0, max: 240, label: "Frame rate", description: "Resample to this many frames per second. 0 keeps the file's rate." },
    size: { type: "vec2i", default: [0, 0], min: 0, label: "Size", description: "Width and height in pixels. 0 for either keeps the file's size." },
    fit: { type: "string", default: "cover", control: "select", options: fitOptions, label: "Fit", description: "How the picture meets a different size: crop to fill, black bars, or stretch." },
    extractFrames: { type: "bool", default: false, label: "Extract frames", description: "Also write every frame as a PNG (slow for long clips) and list the paths on the frames output." },
  },
} as const satisfies NodeDefinition;

export const frameDefinition = {
  apiVersion: 1,
  label: "Video Frame",
  category: "video",
  tags: ["video", "frame", "frame grab", "still", "thumbnail", "poster frame", "extract", "scrub", "per frame"],
  description:
    "One frame of a clip as an image, by frame number or by time. Drive index with an expression such as $F and render a range to run any image graph over a whole clip.",
  icon: "Image",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "A clip, from Source or any edit node." } },
  outputs: { image: { kind: "data", type: "image", description: "The frame at full clip size." } },
  props: {
    file: { type: "string", default: "", label: "File", description: "A video path to read when no clip is wired.", file: true },
    index: { type: "int", default: 0, min: 0, label: "Frame", description: "Frame number, counting from 0; past the end gives the last frame." },
    time: { type: "float", default: -1, label: "Time (s)", description: "Seconds into the clip. Negative uses the frame number instead." },
  },
} as const satisfies NodeDefinition;

export const framesDefinition = {
  apiVersion: 1,
  label: "Video Frames",
  category: "video",
  tags: ["video", "frames", "frame grab", "storyboard", "contact sheet", "thumbnails", "poster frames", "evenly spaced", "extract", "stills"],
  description:
    "Several frames of a clip as image paths with time labels: at listed seconds, at listed fractions of the duration (0.25, 50%), or N evenly spaced. Wire `list` into cascade.image.ContactSheet (it labels each cell with its time) for a storyboard or frame-grab sheet.",
  icon: "Images",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "A clip, from Source or any edit node." } },
  outputs: {
    list: { kind: "data", type: "array", description: "One { path, label, seconds } per frame, in order: the frame PNG's project path and its time label (`12.5s`). Wire into ContactSheet `list`, which shows the labels." },
    labels: { kind: "data", type: "string", description: "The same labels, a line each, as text." },
    info: { kind: "data", type: "object", description: "path, duration, and per frame: seconds, label and file." },
  },
  props: {
    file: { type: "string", default: "", label: "File", description: "A video path to read when no clip is wired.", file: true },
    times: { type: "string", default: "", label: "Times (s)", description: "Comma-separated seconds into the clip, for example `0, 2.5, 10`. Past the end gives the last frame." },
    fractions: { type: "string", default: "", label: "Fractions", description: "Comma-separated positions as a fraction of the duration (`0.25, 0.5`) or percentages (`25%, 50%`)." },
    count: { type: "int", default: 0, min: 0, max: 64, label: "Count", description: "When times and fractions are empty: this many frames evenly spaced through the clip (each in the middle of its share). 0 gives one." },
  },
} as const satisfies NodeDefinition;

export const trimDefinition = {
  apiVersion: 1,
  label: "Video Trim",
  category: "video",
  tags: ["video", "trim", "cut", "clip", "in point", "out point", "subclip", "range", "edit", "shorten", "remove"],
  description: "Keep part of a clip: from a start to an end, in seconds or frames. Audio is cut with it.",
  icon: "Scissors",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "The clip to cut." } },
  outputs: { clip: { kind: "data", type: "object", description: "The kept part." } },
  props: {
    start: { type: "float", default: 0, min: 0, label: "Start", description: "Where the kept part begins." },
    end: { type: "float", default: 0, min: 0, label: "End", description: "Where it ends. 0 keeps everything to the end." },
    unit: {
      type: "string", default: "seconds", control: "select", label: "Unit", description: "Whether Start and End count seconds or frames.",
      options: [{ value: "seconds", label: "Seconds" }, { value: "frames", label: "Frames" }],
    },
  },
} as const satisfies NodeDefinition;

export const concatDefinition = {
  apiVersion: 1,
  label: "Video Concat",
  category: "video",
  tags: ["video", "concat", "concatenate", "join", "append", "sequence", "edit", "cut together", "stitch", "one after another"],
  description:
    "Play clips one after another (hard cuts). Every clip is fitted to the first clip's size and frame rate, or to the size and rate given. Audio is kept only when every clip has it.",
  icon: "Film",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clips: { kind: "data", type: "object", variadic: true, description: "Clips in playing order." } },
  outputs: { clip: { kind: "data", type: "object", description: "The joined clip." } },
  props: {
    size: { type: "vec2i", default: [0, 0], min: 0, label: "Size", description: "Output width and height. 0 uses the first clip's." },
    fps: { type: "float", default: 0, min: 0, max: 240, label: "Frame rate", description: "Output frames per second. 0 uses the first clip's." },
    fit: { type: "string", default: "cover", control: "select", options: fitOptions, label: "Fit", description: "How clips of another shape meet the output size." },
  },
} as const satisfies NodeDefinition;

export const crossfadeDefinition = {
  apiVersion: 1,
  label: "Video Crossfade",
  category: "video",
  tags: ["video", "crossfade", "cross dissolve", "dissolve", "transition", "fade", "wipe", "blend", "mix clips", "edit"],
  description:
    "Blend the end of clip A into the start of clip B over a duration; the result is shorter than both together by that duration. Audio crossfades too when both clips have it. B is fitted to A's size and frame rate.",
  icon: "Blend",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: {
    a: { kind: "data", type: "object", description: "The clip that plays first." },
    b: { kind: "data", type: "object", description: "The clip that fades in." },
  },
  outputs: { clip: { kind: "data", type: "object", description: "A into B." } },
  props: {
    duration: { type: "float", default: 1, min: 0.04, max: 60, label: "Duration (s)", description: "Length of the overlap, shorter than either clip." },
    transition: {
      type: "string", default: "fade", control: "select", label: "Transition", description: "The shape of the blend.",
      options: [
        { value: "fade", label: "Fade" },
        { value: "dissolve", label: "Dissolve (grainy)" },
        { value: "fadeblack", label: "Through black" },
        { value: "fadewhite", label: "Through white" },
        { value: "wipeleft", label: "Wipe left" },
        { value: "wiperight", label: "Wipe right" },
        { value: "slideleft", label: "Slide left" },
        { value: "slideright", label: "Slide right" },
        { value: "circleopen", label: "Circle open" },
        { value: "radial", label: "Radial" },
        { value: "pixelize", label: "Pixelize" },
      ],
    },
    fit: { type: "string", default: "cover", control: "select", options: fitOptions, label: "Fit", description: "How B meets A's size when they differ." },
  },
} as const satisfies NodeDefinition;

export const retimeDefinition = {
  apiVersion: 1,
  label: "Video Retime",
  category: "video",
  tags: ["video", "retime", "speed", "slow motion", "slow down", "speed up", "fps", "frame rate", "time stretch", "faster", "slower"],
  description: "Change a clip's speed and, optionally, its frame rate. Speed 0.5 is half speed (twice as long); audio keeps its pitch.",
  icon: "Gauge",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "The clip to retime." } },
  outputs: { clip: { kind: "data", type: "object", description: "The retimed clip." } },
  props: {
    speed: { type: "float", default: 1, min: 0.05, max: 20, label: "Speed", description: "1 is unchanged, 2 twice as fast, 0.5 half speed." },
    fps: { type: "float", default: 0, min: 0, max: 240, label: "Frame rate", description: "Output frames per second. 0 keeps the clip's rate." },
  },
} as const satisfies NodeDefinition;

export const loopDefinition = {
  apiVersion: 1,
  label: "Video Loop",
  category: "video",
  tags: ["video", "loop", "repeat", "ping pong", "boomerang", "seamless", "cycle"],
  description: "Play a clip several times in a row, or forwards then backwards (ping-pong, which drops audio).",
  icon: "Repeat",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "The clip to repeat." } },
  outputs: { clip: { kind: "data", type: "object", description: "The repeated clip." } },
  props: {
    count: { type: "int", default: 2, min: 1, max: 100, label: "Plays", description: "How many times the clip plays in total." },
    pingpong: { type: "bool", default: false, label: "Ping-pong", description: "Play forwards then backwards as the unit that repeats. Audio is dropped." },
  },
} as const satisfies NodeDefinition;

export const gifDefinition = {
  apiVersion: 1,
  label: "Video GIF",
  category: "export",
  tags: ["gif", "animated gif", "video", "palette", "loop", "export", "web", "share"],
  description: "Write a clip as an animated GIF with a palette made for that clip (two passes, so colours hold up). Needs ffmpeg.",
  icon: "Download",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "The clip to write." } },
  outputs: {
    file: { kind: "data", type: "string", description: "Project path of the GIF." },
    report: { kind: "data", type: "object", description: "file, width, fps, colors, bytes." },
  },
  props: {
    out: { type: "string", default: "", label: "Output", description: "Project path of the .gif. Empty writes to .cascade-cache/video/." },
    fps: { type: "float", default: 15, min: 1, max: 50, label: "Frame rate", description: "GIF frames per second." },
    width: { type: "int", default: 480, min: 16, max: 4096, label: "Width", description: "Pixels wide; height follows the aspect ratio." },
    colors: { type: "int", default: 256, min: 2, max: 256, label: "Colours", description: "Palette size." },
    dither: {
      type: "string", default: "bayer", control: "select", label: "Dither", description: "How colours the palette lacks are approximated.",
      options: [{ value: "bayer", label: "Bayer (even, small)" }, { value: "sierra2_4a", label: "Sierra (smoother)" }, { value: "none", label: "None" }],
    },
    loop: { type: "int", default: 0, min: 0, label: "Loop count", description: "0 loops forever; otherwise this many extra plays." },
  },
} as const satisfies NodeDefinition;

export const perFrameDefinition = {
  apiVersion: 1,
  label: "Video Per Frame",
  category: "video",
  tags: ["video", "per frame", "grade", "filter a clip", "apply graph to video", "every frame", "run graph over clip", "batch frames"],
  description:
    "Run an image graph over every frame of a clip and reassemble the result as a clip. The graph reads the frame through a cascade.video.Frame node with index = $F; this node renders that graph's output node over the frame range (cascade run --frames) and encodes the frames. Needs a `cascade` command in cascade.json commands.",
  icon: "Film",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: { clip: { kind: "data", type: "object", description: "The clip the graph reads (for its frame count and rate, and its audio)." } },
  outputs: {
    clip: { kind: "data", type: "object", description: "The processed clip." },
    report: { kind: "data", type: "object", description: "graph, node, frames, fps, folder." },
  },
  props: {
    graph: { type: "string", default: "", label: "Graph", description: "Project path of the .cascade graph that grades one frame (it must read the clip through video.Frame with index = $F)." },
    node: { type: "string", default: "", label: "Output node", description: "Id of the image node in that graph to render. Empty renders every unconsumed image output." },
    start: { type: "int", default: 0, min: 0, label: "First frame", description: "First frame of the clip to process." },
    end: { type: "int", default: 0, min: 0, label: "End frame", description: "Frame to stop before. 0 processes to the end." },
    folder: { type: "string", default: ".cascade-cache/video/perframe", label: "Frames folder", description: "Where the processed frames are written." },
  },
} as const satisfies NodeDefinition;

export const encodeDefinition = {
  apiVersion: 1,
  label: "Video Encode",
  category: "export",
  tags: ["encode", "export", "render", "mp4", "h264", "prores", "hevc", "alpha", "social", "instagram", "4x5", "video", "frames to video", "mov", "preview", "film", "movie", "save", "images to video"],
  description:
    "Write the finished video. Takes a clip (with its audio, or a wired audio track), a list of frame images, a frame pattern such as renders/foil.%04d.png, or a video file to re-encode. Presets: social-4x5 (1080x1350 H.264 for Instagram), h264, prores4444 (.mov with alpha), hevc-alpha (.mov, Apple), preview (hardware H.264 on a Mac, about twice as fast, falls back to software). Skips the work when the output is already current.",
  icon: "Download",
  runsOn: "server",
  capabilities: ["shell", "files"],
  inputs: {
    clip: { kind: "data", type: "object", description: "A clip to encode." },
    audio: { kind: "data", type: "object", description: "An audio track to lay under the video (replaces the clip's own)." },
    frames: { kind: "data", type: "array", description: "Frame images in order: image values or project paths." },
  },
  outputs: {
    file: { kind: "data", type: "string", description: "Project path of the video written." },
    report: { kind: "data", type: "object", description: "file, preset, codec, width, height, fps, frames, duration, bytes, skipped." },
  },
  props: {
    enabled: { type: "bool", default: true, label: "Encode when cooked", description: "Off does nothing, so a long render can leave the last step for later." },
    preset: {
      type: "string", default: "h264", control: "select", label: "Preset", description: "The delivery target. Each sets codec, size, pixel format and quality.",
      options: [
        { value: "social-4x5", label: "Social 4:5 (1080x1350 H.264)" },
        { value: "h264", label: "H.264 (any size, plays everywhere)" },
        { value: "prores4444", label: "ProRes 4444 (.mov, alpha)" },
        { value: "hevc-alpha", label: "HEVC with alpha (.mov, Apple)" },
        { value: "preview", label: "Preview (hardware H.264, fast, larger files)" },
      ],
    },
    out: { type: "string", default: "", label: "Output", description: "Project path of the file. Empty writes to .cascade-cache/video/. The extension is set by the preset (.mp4 or .mov)." },
    file: { type: "string", default: "", label: "Source video", description: "A video file to re-encode when no clip, frames or pattern are given (resize, change codec).", file: true },
    pattern: { type: "string", default: "", label: "Frame pattern", description: "Numbered frames in ffmpeg form, such as renders/foil.%04d.png, when nothing is wired." },
    startNumber: { type: "int", default: 1, min: 0, label: "First number", description: "The first frame number in the pattern." },
    fps: { type: "float", default: 0, min: 0, max: 240, label: "Frame rate", description: "Output frames per second. 0 uses the clip's rate, or 25 for frames." },
    size: { type: "vec2i", default: [0, 0], min: 0, label: "Size", description: "Output width and height. 0 uses the preset's size (social-4x5) or the source's." },
    width: { type: "int", default: 0, min: 0, label: "Width", description: "Output width with the height following the aspect ratio. 0 is off; Size wins when set." },
    fit: { type: "string", default: "cover", control: "select", options: fitOptions, label: "Fit", description: "How the picture meets a size of another shape." },
    crf: { type: "int", default: 0, min: 0, max: 51, label: "Quality (CRF)", description: "H.264 and HEVC quality, lower is better and larger. 0 uses the preset's (18)." },
    preview: { type: "bool", default: false, label: "Preview", description: "A fast, small check: half size, low quality." },
    overwrite: { type: "bool", default: false, label: "Always re-encode", description: "Encode even when the output is already current for these inputs." },
  },
} as const satisfies NodeDefinition;
