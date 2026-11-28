import {
  INTERMEDIATE_AUDIO,
  INTERMEDIATE_VIDEO,
  VIDEO_CACHE,
  describeClip,
  keyedPath,
  runTool,
  type Clip,
  type MediaContext,
  type Recipe,
} from "./ffmpeg.js";

/**
 * Video fusion. Trim, Retime, Concat, Crossfade and a cutting Source do not
 * render: each returns a lazy clip (its facts, worked out from its inputs, and
 * a recipe of source files and filters). Encode turns the recipe into one
 * `-filter_complex` and runs one ffmpeg; a node that needs a file (Loop, Gif,
 * Frame, Mux ...) calls `realise`, which renders the recipe once to its planned
 * path and reuses that file after. A step already rendered by a reader is read
 * instead of recomputed, whatever else is fused after it.
 */

/** The audio every join normalises to. */
const AUDIO_PREP = "aresample=48000,aformat=channel_layouts=stereo";

/** Intermediate encode arguments for a clip that has (or has not) audio kept. */
export function tail(withAudio: boolean): string[] {
  return withAudio ? [...INTERMEDIATE_VIDEO, ...INTERMEDIATE_AUDIO] : [...INTERMEDIATE_VIDEO, "-an"];
}

/** The recipe a clip stands for: its own, or the file it is. */
export const recipeOf = (clip: Clip): Recipe => clip.recipe ?? { op: "file", path: clip.path, audio: clip.hasAudio };

/** The facts of a clip that is `frames` long at `fps`. */
export const shape = (width: number, height: number, fps: number, frames: number, hasAudio: boolean) =>
  ({ width, height, fps, frames, duration: frames / fps, hasAudio });

/** The source files a recipe reads. */
export function leaves(recipe: Recipe): string[] {
  if (recipe.op === "file") return [recipe.path];
  return (recipe.op === "chain" ? [recipe.from] : recipe.from).flatMap(leaves);
}

const hasAudio = (recipe: Recipe): boolean => (recipe.op === "file" ? recipe.audio : recipe.op === "chain" ? hasAudio(recipe.from) : recipe.audio);

/** A lazy clip: nothing is rendered; `path` is where `realise` will write it. */
export async function lazyClip(media: MediaContext, name: string, node: Recipe, facts: ReturnType<typeof shape>): Promise<Clip> {
  const path = await keyedPath(media, { name, ext: "mp4", dir: VIDEO_CACHE, parts: [node], sources: leaves(node) });
  return { kind: "video.clip", path, ...facts, recipe: { ...node, as: path } as Recipe };
}

/** A clip without its recipe: what nodes hand to the outside as plain facts. */
export function plain(clip: Clip): Omit<Clip, "recipe"> {
  const { recipe: _recipe, ...rest } = clip;
  return rest;
}

export interface Graph {
  /** `-i` files, in input order. */
  readonly inputs: string[];
  readonly filters: string;
  /** Output stream labels, ready for `-map`. */
  readonly video: string;
  readonly audio: string | null;
}

/** Folders of steps already rendered (and so read instead of recomputed). */
async function rendered(media: MediaContext, recipe: Recipe, found = new Set<string>()): Promise<Set<string>> {
  if (recipe.op === "file") return found;
  if (recipe.as && await media.capabilities.files.stat(recipe.as, { signal: media.signal }).catch(() => null)) { found.add(recipe.as); return found; }
  for (const child of recipe.op === "chain" ? [recipe.from] : recipe.from) await rendered(media, child, found);
  return found;
}

/** The one filter graph for a recipe. `-map` labels: `0:v` for a file, `[v3]` for a filter output. */
export async function compile(media: MediaContext, recipe: Recipe): Promise<Graph> {
  const reuse = await rendered(media, recipe);
  const inputs: string[] = [];
  const lines: string[] = [];
  let count = 0;
  const walk = (step: Recipe): { v: string; a: string | null } => {
    if (step.op !== "file" && step.as && reuse.has(step.as)) return walk({ op: "file", path: step.as, audio: hasAudio(step) });
    if (step.op === "file") {
      const index = inputs.push(step.path) - 1;
      return { v: `${index}:v`, a: step.audio ? `${index}:a` : null };
    }
    if (step.op === "chain") {
      const from = walk(step.from);
      const id = ++count;
      lines.push(`[${from.v}]${step.v}[v${id}]`);
      if (from.a) lines.push(`[${from.a}]${step.a}[a${id}]`);
      return { v: `v${id}`, a: from.a ? `a${id}` : null };
    }
    const from = step.from.map(walk);
    const id = ++count;
    from.forEach((one, index) => {
      lines.push(`[${one.v}]${step.v}[p${id}v${index}]`);
      if (step.audio) lines.push(`[${one.a}]${AUDIO_PREP}[p${id}a${index}]`);
    });
    if (step.op === "concat") {
      const joined = from.map((_, index) => `[p${id}v${index}]${step.audio ? `[p${id}a${index}]` : ""}`).join("");
      lines.push(`${joined}concat=n=${from.length}:v=1:a=${step.audio ? 1 : 0}[v${id}]${step.audio ? `[a${id}]` : ""}`);
    } else {
      lines.push(`[p${id}v0][p${id}v1]xfade=${step.xfade}[v${id}]`);
      if (step.audio) lines.push(`[p${id}a0][p${id}a1]acrossfade=${step.acrossfade}[a${id}]`);
    }
    return { v: `v${id}`, a: step.audio ? `a${id}` : null };
  };
  const out = walk(recipe);
  return { inputs, filters: lines.join(";"), video: out.v, audio: out.a };
}

/** `-map` argument for a label from `compile`. */
export const mapLabel = (label: string): string => (label.includes(":") ? label : `[${label}]`);

/** A clip as a file: lazy clips are rendered once to their planned path, plain clips are returned as they are. */
export async function realise(media: MediaContext, who: string, clip: Clip): Promise<Clip> {
  if (!clip.recipe) return clip;
  const { files } = media.capabilities;
  if (!await files.stat(clip.path, { signal: media.signal })) {
    const graph = await compile(media, clip.recipe);
    // ffmpeg does not make folders; a file write does.
    await files.write(`${VIDEO_CACHE}/.keep`, new Uint8Array(), { signal: media.signal });
    await runTool(media, who, "ffmpeg", [
      "-nostdin", "-y", "-loglevel", "error", ...graph.inputs.flatMap((path) => ["-i", path]), "-filter_complex", graph.filters,
      "-map", mapLabel(graph.video), ...(graph.audio ? ["-map", mapLabel(graph.audio)] : []), ...tail(graph.audio !== null), clip.path,
    ]);
  }
  return describeClip(media, who, clip.path);
}
