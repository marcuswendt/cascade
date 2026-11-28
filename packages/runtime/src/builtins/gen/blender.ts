/**
 * `cascade.gen.Blender`: the pure parts. The command line, the Python prelude
 * and epilogue that wrap a user's script, the frame file names and the one-line
 * fixes. The shell call itself lives in execute.ts, so tests need no Blender.
 */

import { isCommandRefused } from "../media.js";

const NAME = "cascade.gen.Blender";

const BLENDER_MAC_APP = "/Applications/Blender.app/Contents/MacOS/Blender";
export const FORMAT_EXT: Record<string, string> = { PNG: "png", JPEG: "jpg", OPEN_EXR: "exr", TIFF: "tif" };

export interface BlenderPlan {
  readonly blend: string;
  readonly script: string;
  readonly params: Record<string, unknown>;
  readonly frame: number;
  readonly frameStart: number;
  readonly frameEnd: number;
  readonly engine: string;
  readonly width: number;
  readonly height: number;
  readonly format: string;
  readonly folder: string;
  readonly name: string;
  /** Where the combined Python file is written, project-relative. */
  readonly scriptPath: string;
}

const isRange = (plan: Pick<BlenderPlan, "frameStart" | "frameEnd">) => plan.frameEnd > plan.frameStart;

/** The frames Blender will write, project-relative: name_0001.png and on. */
export function framePaths(plan: BlenderPlan): string[] {
  const ext = FORMAT_EXT[plan.format] ?? "png";
  const folder = plan.folder.replace(/\/+$/, "");
  const first = isRange(plan) ? plan.frameStart : plan.frame;
  const last = isRange(plan) ? plan.frameEnd : plan.frame;
  const out: string[] = [];
  for (let f = first; f <= last; f++) out.push(`${folder}/${plan.name}_${String(f).padStart(4, "0")}.${ext}`);
  return out;
}

const PRELUDE = `import json, sys

def cascade_params():
    """The parameters the Blender node passed: a dict."""
    argv = sys.argv
    return json.loads(argv[argv.index("--") + 1]) if "--" in argv else {}

`;

/** The user's script wrapped: params helper first, then the script, then the node's render settings. */
export function combinedScript(plan: BlenderPlan, userSource: string): string {
  const settings: string[] = ["import bpy as _bpy", "_scene = _bpy.context.scene"];
  if (plan.engine) settings.push(`_scene.render.engine = ${JSON.stringify(plan.engine)}`);
  if (plan.width > 0) settings.push(`_scene.render.resolution_x = ${Math.trunc(plan.width)}`);
  if (plan.height > 0) settings.push(`_scene.render.resolution_y = ${Math.trunc(plan.height)}`);
  if (plan.width > 0 || plan.height > 0) settings.push("_scene.render.resolution_percentage = 100");
  return `${PRELUDE}\n${userSource}\n\n# cascade.gen.Blender render settings\n${settings.join("\n")}\n`;
}

/** The arguments after the Blender executable. Order matters: Blender runs them left to right. */
export function blenderArgs(plan: BlenderPlan): string[] {
  const args = ["-b"];
  if (plan.blend) args.push(plan.blend);
  args.push("--python-exit-code", "1", "--python", plan.scriptPath);
  args.push("-o", `${plan.folder.replace(/\/+$/, "")}/${plan.name}_####`, "-F", plan.format, "-x", "1");
  if (isRange(plan)) args.push("-s", String(plan.frameStart), "-e", String(plan.frameEnd), "-a");
  else args.push("-f", String(plan.frame));
  args.push("--", JSON.stringify(plan.params));
  return args;
}

export function checkBlenderPlan(plan: BlenderPlan): void {
  if (!FORMAT_EXT[plan.format]) throw new Error(`${NAME}: unknown format "${plan.format}". Use one of: ${Object.keys(FORMAT_EXT).join(", ")}.`);
  if (!plan.name || /[\\/]/.test(plan.name) || plan.name.includes("..")) throw new Error(`${NAME}: name must be a file name stem like "render", not a path (use the folder prop for folders).`);
  if (plan.frameEnd > 0 && plan.frameEnd < plan.frameStart) throw new Error(`${NAME}: End frame ${plan.frameEnd} is before Start frame ${plan.frameStart}. Set frameStart and frameEnd for a range, or both to 0 for a still at "frame".`);
  if (isRange(plan) && plan.frameEnd - plan.frameStart > 2000) throw new Error(`${NAME}: ${plan.frameEnd - plan.frameStart + 1} frames is too many for one node call; render in chunks of 2000 or fewer.`);
}

/** When the shell cannot start Blender: say what to add, with both known places. */
export function missingBlender(alias: string, detail: string): Error {
  return new Error(
    `${NAME}: Blender could not start through the "${alias}" command (${detail.slice(0, 160)}). Add it to cascade.json: "commands": { "${alias}": "blender" } when it is on PATH (brew install --cask blender), or "commands": { "${alias}": "${BLENDER_MAC_APP}" } for the macOS app.`,
  );
}

export function isMissingBlender(message: string): boolean {
  return isCommandRefused(message) || /ENOENT|spawn/i.test(message);
}
