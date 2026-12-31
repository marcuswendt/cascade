import type { NodeDefinition } from "@cascade/contracts";

/**
 * `cascade.anim.*` (optional library, declare "anim" in cascade.json):
 * values and strings over time. Every node reads the frame from a prop bound to
 * `$F` (and `$FPS`), so it is a pure function of its props: pin `frame` to a
 * number for a still, or open the graph at any frame.
 */

export const keyframesDefinition = {
  apiVersion: 1,
  label: "Keyframes",
  description: "A number over frames with easing between keys: linear, ease in, ease out, ease in-out, cubic bezier, steps or hold. Wire it into an input, or read it for fades, moves and counters.",
  category: "data",
  tags: ["keyframe", "animate", "ease", "easing", "curve", "timeline", "tween", "fade", "move", "bezier", "steps", "over time", "animation"],
  icon: "Spline",
  runsOn: "portable",
  inputs: {},
  outputs: { value: { kind: "data", type: "float", description: "The value at this frame." } },
  props: {
    frame: { type: "float", default: 1, expression: "$F", label: "Frame", description: "Bound to $F. Pin a number for a still." },
    keys: {
      type: "array", label: "Keys",
      description: "{ frame, value, ease? } keys. The ease on a key says how the value leaves it; the ends are held.",
      default: [{ frame: 1, value: 0 }, { frame: 25, value: 1 }],
    },
    ease: {
      type: "string", default: "ease-in-out", label: "Ease", control: "select",
      description: "Curve for every segment whose key has no ease of its own.",
      options: [
        { value: "linear", label: "Linear" }, { value: "ease-in", label: "Ease in" }, { value: "ease-out", label: "Ease out" },
        { value: "ease-in-out", label: "Ease in-out" }, { value: "cubic-bezier", label: "Cubic bezier" },
        { value: "steps", label: "Steps" }, { value: "hold", label: "Hold" },
      ],
    },
    bezier: { type: "vec4", default: [0.25, 0.1, 0.25, 1], min: -2, max: 2, step: 0.01, label: "Bezier", description: "Control points x1, y1, x2, y2 for the cubic bezier ease." },
    steps: { type: "int", default: 4, min: 1, max: 200, step: 1, label: "Steps", description: "Number of steps for the steps ease." },
  },
} as const satisfies NodeDefinition;

export const easeDefinition = {
  apiVersion: 1,
  label: "Ease",
  description: "Reshapes a 0..1 progress value through an easing curve: ease in, ease out, ease in-out, cubic bezier, steps or hold.",
  category: "data",
  tags: ["ease", "easing", "curve", "smooth", "bezier", "steps", "progress", "tween"],
  icon: "Spline",
  runsOn: "portable",
  inputs: { value: { kind: "data", type: "float", default: 0, description: "Progress, 0 to 1 (clamped)." } },
  outputs: { value: { kind: "data", type: "float", description: "The eased progress, 0 to 1." } },
  props: {
    ease: {
      type: "string", default: "ease-in-out", label: "Ease", control: "select",
      description: "The curve.",
      options: [
        { value: "linear", label: "Linear" }, { value: "ease-in", label: "Ease in" }, { value: "ease-out", label: "Ease out" },
        { value: "ease-in-out", label: "Ease in-out" }, { value: "cubic-bezier", label: "Cubic bezier" },
        { value: "steps", label: "Steps" }, { value: "hold", label: "Hold" },
      ],
    },
    bezier: { type: "vec4", default: [0.25, 0.1, 0.25, 1], min: -2, max: 2, step: 0.01, label: "Bezier", description: "Control points x1, y1, x2, y2 for the cubic bezier ease." },
    steps: { type: "int", default: 4, min: 1, max: 200, step: 1, label: "Steps", description: "Number of steps for the steps ease." },
  },
} as const satisfies NodeDefinition;

export const wiggleDefinition = {
  apiVersion: 1,
  label: "Wiggle",
  description: "Seeded smooth random motion around a centre value: jitter, drift, handheld shake or flicker. The same seed and frame always give the same number.",
  category: "data",
  tags: ["wiggle", "noise", "jitter", "shake", "random", "drift", "flicker", "seed", "handheld", "shaky", "random movement"],
  icon: "Activity",
  runsOn: "portable",
  inputs: {},
  outputs: { value: { kind: "data", type: "float", description: "centre plus amplitude times noise in [-1, 1]." } },
  props: {
    frame: { type: "float", default: 1, expression: "$F", label: "Frame", description: "Bound to $F." },
    fps: { type: "float", default: 25, expression: "$FPS", label: "FPS", description: "Bound to $FPS; turns frames into seconds." },
    seed: { type: "int", default: 1, min: 0, max: 1000000, step: 1, label: "Seed", description: "Different seeds give different motion." },
    frequency: { type: "float", default: 2, min: 0.01, max: 60, step: 0.01, label: "Frequency", description: "Wiggles per second." },
    amplitude: { type: "float", default: 1, min: -100000, max: 100000, step: 0.01, label: "Amplitude", description: "Largest distance from the centre." },
    octaves: { type: "int", default: 1, min: 1, max: 8, step: 1, label: "Octaves", description: "Layers of finer, quieter wiggle added on top." },
    center: { type: "float", default: 0, min: -100000, max: 100000, step: 0.01, label: "Centre", description: "The value the wiggle moves around." },
  },
} as const satisfies NodeDefinition;

export const textAnimateDefinition = {
  apiVersion: 1,
  label: "Text Animate",
  description: "The string to show on this frame: decode letter by letter, typewriter, counter from a to b, or a ticking clock with a blinking colon. Wire it into Text's content input.",
  category: "type",
  tags: ["text", "type", "typewriter", "decode", "scramble", "counter", "count up", "clock", "timecode", "ticker", "letters", "animate"],
  icon: "Type",
  runsOn: "portable",
  inputs: {},
  outputs: {
    text: { kind: "data", type: "string", description: "The string for this frame." },
    progress: { kind: "data", type: "float", description: "How far the effect has run, 0 to 1." },
    done: { kind: "data", type: "bool", description: "True once the effect has finished." },
  },
  props: {
    mode: {
      type: "string", default: "decode", label: "Mode", control: "select",
      description: "decode: letters cycle random glyphs then lock; typewriter: letters appear in order; counter: a number from a to b; clock: hh:mm:ss ticking.",
      options: [{ value: "decode", label: "Decode" }, { value: "typewriter", label: "Typewriter" }, { value: "counter", label: "Counter" }, { value: "clock", label: "Clock" }],
    },
    frame: { type: "float", default: 1, expression: "$F", label: "Frame", description: "Bound to $F." },
    fps: { type: "float", default: 25, expression: "$FPS", label: "FPS", description: "Bound to $FPS." },
    start: { type: "float", default: 1, min: -100000, max: 100000, step: 1, label: "Start Frame", description: "Frame the effect begins on." },
    duration: { type: "float", default: 25, min: 0, max: 100000, step: 1, label: "Duration", description: "Frames from the first letter starting to the last finishing (decode, typewriter, counter)." },
    text: { type: "string", default: "LONDON 51.5074 N", label: "Text", description: "The final text (decode, typewriter)." },
    charset: { type: "string", default: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", label: "Glyphs", description: "Glyphs a decoding letter cycles through." },
    seed: { type: "int", default: 1, min: 0, max: 1000000, step: 1, label: "Seed", description: "Seed for the decode glyphs." },
    settle: { type: "float", default: 8, min: 1, max: 1000, step: 1, label: "Settle", description: "Frames each decoding letter cycles before it locks." },
    rate: { type: "float", default: 2, min: 1, max: 100, step: 1, label: "Glyph Rate", description: "Frames between glyph changes while decoding." },
    scrambleBefore: { type: "bool", default: false, label: "Scramble Before", description: "Show cycling glyphs for letters that have not started (otherwise blank)." },
    cursor: { type: "string", default: "", label: "Cursor", description: "Typewriter cursor glyph that blinks after the last letter, such as _ ; empty for none." },
    from: { type: "float", default: 0, min: -1000000000, max: 1000000000, step: 0.1, label: "From", description: "Counter start value." },
    to: { type: "float", default: 100, min: -1000000000, max: 1000000000, step: 0.1, label: "To", description: "Counter end value." },
    decimals: { type: "int", default: 0, min: 0, max: 8, step: 1, label: "Decimals", description: "Decimal places for the counter." },
    pad: { type: "int", default: 0, min: 0, max: 16, step: 1, label: "Pad", description: "Minimum digits before the point, zero padded." },
    prefix: { type: "string", default: "", label: "Prefix", description: "Text before the counter number." },
    suffix: { type: "string", default: "", label: "Suffix", description: "Text after the counter number, such as a degree sign." },
    ease: {
      type: "string", default: "ease-out", label: "Ease", control: "select",
      description: "Curve of the counter.",
      options: [
        { value: "linear", label: "Linear" }, { value: "ease-in", label: "Ease in" }, { value: "ease-out", label: "Ease out" },
        { value: "ease-in-out", label: "Ease in-out" }, { value: "steps", label: "Steps" }, { value: "hold", label: "Hold" },
      ],
    },
    clockStart: { type: "string", default: "06:42:10", label: "Clock Start", description: "Clock time at the start frame, hh:mm:ss." },
    clockRate: { type: "float", default: 1, min: -100000, max: 100000, step: 0.1, label: "Clock Rate", description: "Clock seconds per real second (1 is real time)." },
    showSeconds: { type: "bool", default: true, label: "Show Seconds", description: "hh:mm:ss, or hh:mm when off." },
    blink: { type: "bool", default: true, label: "Blink Colon", description: "Hide the colons in the second half of every second." },
    colonOff: { type: "string", default: " ", label: "Hidden Colon", description: "What replaces a hidden colon." },
  },
} as const satisfies NodeDefinition;

export const sequenceDefinition = {
  apiVersion: 1,
  label: "Sequence",
  description: "Lays shots on a timeline by start frame and duration, with fade in and out lengths. Outputs the active shot's name, index, local time and opacity for this frame.",
  category: "data",
  tags: ["sequence", "timeline", "shots", "edit", "cue", "transition", "fade", "titles", "scene", "storyboard"],
  icon: "GanttChart",
  runsOn: "portable",
  inputs: {},
  outputs: {
    shot: { kind: "data", type: "string", description: "Name of the active shot; empty when none is active." },
    index: { kind: "data", type: "int", description: "Position of the active shot in the list; -1 when none." },
    frame: { kind: "data", type: "float", description: "Frames since the active shot started." },
    time: { kind: "data", type: "float", description: "Seconds since the active shot started." },
    progress: { kind: "data", type: "float", description: "How far through the active shot, 0 to 1." },
    opacity: { kind: "data", type: "float", description: "Fade 0 to 1 from the shot's in and out lengths; 0 when none is active." },
    active: { kind: "data", type: "bool", description: "True when a shot is active." },
  },
  props: {
    frame: { type: "float", default: 1, expression: "$F", label: "Frame", description: "Bound to $F." },
    fps: { type: "float", default: 25, expression: "$FPS", label: "FPS", description: "Bound to $FPS." },
    shots: {
      type: "array", label: "Shots",
      description: "{ name, start, duration, in?, out? } in frames; in and out are fade lengths. Where shots overlap the one that started last wins.",
      default: [{ name: "a", start: 1, duration: 25, in: 5, out: 5 }, { name: "b", start: 26, duration: 25, in: 5, out: 5 }],
    },
    ease: {
      type: "string", default: "ease-in-out", label: "Fade Ease", control: "select",
      description: "Curve of the fades.",
      options: [{ value: "linear", label: "Linear" }, { value: "ease-in", label: "Ease in" }, { value: "ease-out", label: "Ease out" }, { value: "ease-in-out", label: "Ease in-out" }],
    },
  },
} as const satisfies NodeDefinition;
