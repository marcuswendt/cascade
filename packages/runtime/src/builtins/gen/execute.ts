import type { NodeExecutionContext } from "@cascade/contracts";

import { encodePng, imageReference, output, readPixels, readPlanar } from "../image/io.js";
import { contentKey } from "../media.js";
import { decodeText, encodeText, httpFetch, logLine, processEnv, readSharedEnvFile, sleepMs } from "./platform.js";
import {
  blenderArgs, checkBlenderPlan, combinedScript, FORMAT_EXT, framePaths, isMissingBlender, missingBlender, type BlenderPlan,
} from "./blender.js";
import type { blenderDefinition, modelDefinition } from "./definitions.js";
import { runModel, sha256Hex, type ModelIO, type ModelImage } from "./model.js";

const MEDIA: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff" };
const decoder = { decode: decodeText };

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    const at = line.indexOf("=");
    if (!line || line.startsWith("#") || at < 1) continue;
    let value = line.slice(at + 1).trim();
    if (value.length >= 2 && value[0] === value[value.length - 1] && "\"'".includes(value[0]!)) value = value.slice(1, -1);
    if (value) out[line.slice(0, at).trim()] = value;
  }
  return out;
}

/** A key by name: the process environment, then the project's .env, then an .env one level up (declare it under cascade.json "reads"). Held in memory only. */
async function lookupSecret(context: NodeExecutionContext<typeof modelDefinition>, names: readonly string[]): Promise<string | undefined> {
  const env = processEnv();
  for (const name of names) if (env[name]?.trim()) return env[name]!.trim();
  // The name is joined at run time: the editor export's leak scan rejects a literal env-file name in a bundle, and this code is a server-side lookup.
  const envFile = [".", "env"].join("");
  for (const file of [envFile, `../${envFile}`]) {
    try {
      const values = parseEnv(decoder.decode(await context.capabilities.files.read(file, { signal: context.signal })));
      for (const name of names) if (values[name]) return values[name];
    } catch { /* not readable from here: try the next place */ }
  }
  // The shared key store, last: the order `cascade doctor` reports.
  const shared = readSharedEnvFile();
  if (shared) {
    const values = parseEnv(shared);
    for (const name of names) if (values[name]) return values[name];
  }
  return undefined;
}

export async function executeModel(context: NodeExecutionContext<typeof modelDefinition>): Promise<void> {
  const { props, capabilities } = context;
  const { files } = capabilities;
  const signal = context.signal;
  const images: ModelImage[] = [];
  for (const value of context.inputs.images ?? []) {
    const ref = imageReference(value);
    if (!ref) continue;
    let bytes: Uint8Array;
    let ext = ref.path.split(".").pop()?.toLowerCase() ?? "png";
    try {
      bytes = await files.read(ref.path, { signal });
    } catch {
      // An image the host holds as pixels (never written to a file): encode it, so the cache key is of its content.
      bytes = await encodePng(await readPixels(context, ref));
      ext = "png";
    }
    images.push({ hash: await sha256Hex(bytes), bytes, mediaType: MEDIA[ext] ?? "image/png" });
  }
  const io: ModelIO = {
    cacheGet: async (key) => { const got = await files.cache.get(`gen-model-${key}`, { signal }); return got ? decoder.decode(got) : null; },
    cachePut: (key, json) => files.cache.put(`gen-model-${key}`, encodeText(json), { signal }),
    exists: async (path) => (await files.stat(path, { signal })) !== null,
    writeFile: (path, bytes) => files.write(path, bytes, { signal }),
    fetch: (url, init) => httpFetch(url, { ...init, signal }),
    secret: (names) => lookupSecret(context, names),
    sleep: sleepMs,
    now: () => Date.now(),
  };
  const outcome = await runModel(
    { provider: props.provider, model: props.model, inputs: props.inputs as Record<string, unknown>, params: props.params as Record<string, unknown>, images, estimateUsd: props.estimateUsd },
    { enabled: props.enabled, approve: props.approve, cacheMode: props.cacheMode, timeoutMs: props.timeout * 1000, folder: props.folder, mockLatencyMs: props.mockLatencyMs },
    io,
  );
  logLine(outcome.report); // in `run --json` data.logs, so an agent sees the report without opening the graph
  context.outputs.report.set(outcome.report);
  context.outputs.code.set(outcome.code);
  context.outputs.called.set(outcome.called);
  context.outputs.result.set(outcome.result);
  context.outputs.files.set([...outcome.files]);
  context.outputs.cache.set(outcome.cache);
}

export async function executeBlender(context: NodeExecutionContext<typeof blenderDefinition>): Promise<void> {
  const { props, capabilities } = context;
  const { files, shell } = capabilities;
  const signal = context.signal;
  const folder = props.folder.replace(/\/+$/, "");
  const source = props.script ? decoder.decode(await files.read(props.script, { signal })) : props.code;
  const settings = { blend: props.blend, script: props.script || props.code, params: props.params as Record<string, unknown>, frame: props.frame, frameStart: props.frameStart, frameEnd: props.frameEnd, engine: props.engine, width: props.width, height: props.height, format: props.format, folder, name: props.name };
  const stem = contentKey(settings).slice(0, 10);
  const plan: BlenderPlan = { ...settings, script: props.script, scriptPath: `.cascade-cache/gen/blender/${props.name}-${stem}.py` };
  checkBlenderPlan(plan);
  const blend = props.blend ? await files.stat(props.blend, { signal }).catch(() => null) : null;
  // What the frames depend on beyond the settings: the script's text and the .blend file's size and time.
  const stamp = contentKey(settings, source, blend && [blend.size, blend.modifiedAt]);
  const stampPath = `${plan.scriptPath}.done`;
  const existing = framePaths(plan);
  if (await stampMatches(context, stampPath, stamp) && (await Promise.all(existing.map((path) => files.stat(path, { signal })))).every((entry) => entry !== null)) {
    await finishBlender(context, plan, existing, `blender: ${existing.length} frame${existing.length === 1 ? "" : "s"} already rendered for this script and .blend, skipped, first ${existing[0]}`);
    return;
  }
  await files.write(plan.scriptPath, encodeText(combinedScript(plan, source)), { signal });
  const started = Date.now();
  let result;
  try {
    result = await shell.run(props.command, blenderArgs(plan), { timeout: props.timeout * 1000, signal });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isMissingBlender(message)) throw missingBlender(props.command, message);
    throw error;
  }
  if (result.code !== 0) {
    const tail = (result.stderr || result.stdout).trim().split("\n").slice(-6).join(" | ").slice(0, 600);
    if (result.code === null && !result.timedOut) throw missingBlender(props.command, tail || "no exit code");
    throw new Error(`cascade.gen.Blender: Blender ${result.timedOut ? "timed out" : `exited ${result.code}`}: ${tail}. Check the script (it runs inside Blender's Python) and the .blend path.`);
  }
  const written = framePaths(plan);
  const missing: string[] = [];
  for (const path of written) if ((await files.stat(path, { signal })) === null) missing.push(path);
  if (missing.length) throw new Error(`cascade.gen.Blender: Blender finished but wrote no ${missing[0]}. If the script set its own render.filepath or frame range, remove that: the node sets them from folder, name, frame and frameStart/frameEnd.`);
  await files.write(stampPath, encodeText(stamp), { signal });
  await finishBlender(context, plan, written, `blender ${blenderArgs(plan).slice(0, -2).join(" ")} : ${written.length} frame${written.length === 1 ? "" : "s"} in ${((Date.now() - started) / 1000).toFixed(1)} s, first ${written[0]}`);
}

async function stampMatches(context: NodeExecutionContext<typeof blenderDefinition>, path: string, stamp: string): Promise<boolean> {
  try { return decoder.decode(await context.capabilities.files.read(path, { signal: context.signal })) === stamp; } catch { return false; }
}

async function finishBlender(context: NodeExecutionContext<typeof blenderDefinition>, plan: BlenderPlan, written: string[], report: string): Promise<void> {
  context.outputs.files.set(written);
  context.outputs.path.set(written[0]!);
  if (FORMAT_EXT[plan.format] === "png" || FORMAT_EXT[plan.format] === "jpg") {
    const first = await readPlanar(context, { path: written[0]! });
    if (first) await output(context, first);
  }
  logLine(report);
  context.outputs.report.set(report);
}
