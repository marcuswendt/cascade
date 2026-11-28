/**
 * `cascade.gen.Model`: the plan (cache key, approval code, cost estimate, report)
 * and the run, with every effect (fetch, cache, files, keys, sleep) injected so
 * tests drive it with no network. Keys are looked up through `io.secret`, used
 * in a request header and never put in a report, a result or a thrown message.
 */

import { digest, encodeText, fromBase64, hostOf, newBlob, newForm, toBase64, type HttpInit, type HttpResponse } from "./platform.js";

const PROVIDERS =["mock", "fal", "gemini", "magnific", "topaz"] as const;
export type Provider = (typeof PROVIDERS)[number];
const CACHE_MODES = ["auto", "read-only", "rebuild"] as const;

export interface ModelImage { readonly hash: string; readonly bytes: Uint8Array; readonly mediaType: string }

export interface ModelRequest {
  readonly provider: string;
  readonly model: string;
  readonly inputs: Record<string, unknown>;
  readonly params: Record<string, unknown>;
  readonly images: readonly ModelImage[];
  readonly estimateUsd: number;
}

export interface ModelMode {
  readonly enabled: boolean;
  readonly approve: string;
  readonly cacheMode: string;
  readonly timeoutMs: number;
  readonly folder: string;
  /** Mock provider only: wait this long before answering, to stand in for a network call. 0 (default) answers at once. */
  readonly mockLatencyMs?: number;
}

export interface ModelIO {
  cacheGet(key: string): Promise<string | null>;
  cachePut(key: string, json: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  fetch(url: string, init?: HttpInit): Promise<HttpResponse>;
  secret(names: readonly string[]): Promise<string | undefined>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface ModelOutcome {
  readonly report: string;
  readonly code: string;
  readonly called: boolean;
  readonly result: Record<string, unknown>;
  readonly files: readonly string[];
  readonly cache: Record<string, unknown>;
}

const NAME = "cascade.gen.Model";

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const hash = await digest(typeof data === "string" ? encodeText(data) : data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** JSON with sorted keys, so the same settings always hash the same. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The cache key: input image content plus every setting that changes the call. Not enabled, not approve. */
export function cacheKey(req: ModelRequest): Promise<string> {
  return sha256Hex(stableJson({ v: "gen-model-1", provider: req.provider, model: req.model, inputs: req.inputs, params: req.params, images: req.images.map((i) => i.hash) }));
}

/** What a person types into `approve`: tied to this exact call, so a changed prompt needs a new code. */
export async function approvalCode(key: string): Promise<string> {
  return (await sha256Hex(`approve:${key}`)).slice(0, 10);
}

export interface Estimate { readonly usd: number | null; readonly basis: string }

/** A rough price from list prices at the date below; `estimateUsd` overrides it. Always labelled an estimate. */
export function estimate(req: ModelRequest): Estimate {
  if (req.estimateUsd > 0) return { usd: req.estimateUsd, basis: "set by estimateUsd" };
  switch (req.provider) {
    case "mock": return { usd: 0, basis: "mock, no cost" };
    case "fal": {
      if (req.model.includes("camera-controls")) {
        const seconds = Number(req.params.duration ?? 6) || 6;
        return { usd: Math.round(seconds * 0.0375 * 1000) / 1000, basis: `0.0375 USD/s x ${seconds} s (fal list price, 2026-11-25)` };
      }
      return { usd: null, basis: "unknown for this endpoint: check the fal pricing page or set estimateUsd" };
    }
    case "gemini": return { usd: 0.04, basis: "about 0.04 USD per image (list price, 2026-11)" };
    case "magnific": return { usd: null, basis: "Magnific credits by output size: check your plan or set estimateUsd" };
    case "topaz": return { usd: null, basis: "Topaz credits: 1 per image up to 24 MP output" };
    default: return { usd: null, basis: "unknown provider" };
  }
}

const usd = (e: Estimate) => (e.usd === null ? "cost unknown" : `about $${e.usd.toFixed(e.usd < 1 ? 3 : 2)}`);

/** One-line fix for a bad provider, model or cache mode. */
function checkRequest(req: ModelRequest, cacheMode: string): void {
  if (!(PROVIDERS as readonly string[]).includes(req.provider)) {
    throw new Error(`${NAME}: unknown provider "${req.provider}". Use one of: ${PROVIDERS.join(", ")}.`);
  }
  if (!(CACHE_MODES as readonly string[]).includes(cacheMode)) {
    throw new Error(`${NAME}: unknown cacheMode "${cacheMode}". Use one of: ${CACHE_MODES.join(", ")}.`);
  }
  if ((req.provider === "fal" || req.provider === "gemini") && !req.model) {
    throw new Error(`${NAME}: ${req.provider} needs a model. Set model to ${req.provider === "fal" ? "a fal endpoint, e.g. minimax/h3-max/camera-controls" : "a Gemini model id, e.g. gemini-2.5-flash-image"}.`);
  }
  if ((req.provider === "magnific" || req.provider === "topaz") && req.images.length === 0) {
    throw new Error(`${NAME}: ${req.provider} upscales an image: wire one into "images".`);
  }
}

interface Media { readonly url?: string; readonly bytes?: Uint8Array; readonly ext: string }
interface ProviderResult { readonly response: Record<string, unknown>; readonly media: Media[] }

/** The environment variables each paid provider reads (also read by the CLI's preflight). */
export const KEY_NAMES: Record<string, readonly string[]> = {
  fal: ["FAL_KEY"], gemini: ["GOOGLE_API_KEY", "GEMINI_API_KEY"], magnific: ["MAGNIFIC_KEY"], topaz: ["TOPAZ_API_KEY"],
};

async function need(io: ModelIO, provider: string): Promise<string> {
  const names = KEY_NAMES[provider] ?? [];
  const found = await io.secret(names);
  if (!found) throw new Error(`${NAME}: no ${names.join(" or ")} for ${provider}. Set it in the environment or in an .env the project can read (cascade.json "reads"); it is never printed.`);
  return found;
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return toBase64(text);
}
function unbase64(text: string): Uint8Array {
  const raw = fromBase64(text);
  return Uint8Array.from(raw, (c: string) => c.charCodeAt(0));
}
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav" };
const extOfUrl = (url: string) => /\.([a-z0-9]{2,4})(?:\?|$)/i.exec(url)?.[1]?.toLowerCase() ?? "bin";

async function json(response: HttpResponse, what: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${NAME}: ${what} answered HTTP ${response.status}: ${text.slice(0, 240)}`);
  try { return JSON.parse(text) as Record<string, unknown>; } catch { throw new Error(`${NAME}: ${what} did not answer JSON: ${text.slice(0, 120)}`); }
}

async function poll(io: ModelIO, mode: ModelMode, what: string, step: () => Promise<Record<string, unknown> | null>): Promise<Record<string, unknown>> {
  const deadline = io.now() + mode.timeoutMs;
  // First look after 1 s (fast jobs finish quickly), then 2 s, 4 s, and 5 s from there on.
  for (let wait = 1000; ; wait = Math.min(5000, wait * 2)) {
    const done = await step();
    if (done) return done;
    if (io.now() > deadline) throw new Error(`${NAME}: ${what} still running after ${Math.round(mode.timeoutMs / 1000)} s. Raise timeout and re-run; the job id is kept in the provider's queue.`);
    await io.sleep(wait);
  }
}

async function callFal(req: ModelRequest, mode: ModelMode, io: ModelIO): Promise<ProviderResult> {
  const key = await need(io, "fal");
  const headers = { Authorization: `Key ${key}`, "Content-Type": "application/json" };
  const first = req.images[0];
  const body = { ...(first ? { image_url: `data:${first.mediaType};base64,${base64(first.bytes)}` } : {}), ...req.inputs, ...req.params };
  const submitted = await json(await io.fetch(`https://queue.fal.run/${req.model}`, { method: "POST", headers, body: JSON.stringify(body) }), "fal");
  let result = submitted;
  if (typeof submitted.status_url === "string" && typeof submitted.response_url === "string") {
    const statusUrl = submitted.status_url;
    await poll(io, mode, "the fal job", async () => {
      const status = await json(await io.fetch(statusUrl, { headers }), "fal status");
      if (status.status === "FAILED" || status.status === "ERROR") throw new Error(`${NAME}: the fal job failed: ${JSON.stringify(status).slice(0, 240)}`);
      return status.status === "COMPLETED" ? status : null;
    });
    result = await json(await io.fetch(submitted.response_url, { headers }), "fal result");
  }
  const media: Media[] = [];
  const add = (v: unknown) => { const url = (v as { url?: unknown } | undefined)?.url; if (typeof url === "string") media.push({ url, ext: extOfUrl(url) }); };
  add(result.video); add(result.image); add(result.audio);
  if (Array.isArray(result.images)) result.images.forEach(add);
  return { response: result, media };
}

async function callGemini(req: ModelRequest, io: ModelIO): Promise<ProviderResult> {
  const key = await need(io, "gemini");
  const parts: unknown[] = [];
  const prompt = req.inputs.prompt;
  if (typeof prompt === "string" && prompt) parts.push({ text: prompt });
  for (const image of req.images) parts.push({ inline_data: { mime_type: image.mediaType, data: base64(image.bytes) } });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${req.model}:generateContent`;
  const body = { contents: [{ parts }], ...(Object.keys(req.params).length ? { generationConfig: req.params } : {}) };
  const answer = await json(await io.fetch(url, { method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) }), "Gemini");
  const media: Media[] = [];
  const texts: string[] = [];
  const candidates = (answer.candidates as Array<{ content?: { parts?: Array<Record<string, any>> } }> | undefined) ?? [];
  for (const part of candidates[0]?.content?.parts ?? []) {
    const inline = part.inlineData ?? part.inline_data;
    if (inline?.data) media.push({ bytes: unbase64(String(inline.data)), ext: EXT[String(inline.mimeType ?? inline.mime_type)] ?? "png" });
    else if (typeof part.text === "string") texts.push(part.text);
  }
  if (media.length === 0 && texts.length === 0) throw new Error(`${NAME}: Gemini returned no image or text (blocked or empty): ${JSON.stringify(answer).slice(0, 240)}`);
  return { response: { text: texts.join("\n"), images: media.length }, media };
}

async function callMagnific(req: ModelRequest, mode: ModelMode, io: ModelIO): Promise<ProviderResult> {
  const key = await need(io, "magnific");
  const base = "https://api.magnific.com/v1/ai/image-upscaler";
  const headers = { "x-magnific-api-key": key, "Content-Type": "application/json" };
  const created = await json(await io.fetch(base, { method: "POST", headers, body: JSON.stringify({ scale_factor: "2x", ...req.params, image: base64(req.images[0]!.bytes) }) }), "Magnific");
  const taskId = (created.data as { task_id?: string } | undefined)?.task_id;
  if (!taskId) throw new Error(`${NAME}: Magnific returned no task_id: ${JSON.stringify(created).slice(0, 200)}`);
  const done = await poll(io, mode, "the Magnific task", async () => {
    const data = ((await json(await io.fetch(`${base}/${taskId}`, { headers }), "Magnific status")).data ?? {}) as Record<string, unknown>;
    if (data.status === "FAILED") throw new Error(`${NAME}: Magnific task ${taskId} failed.`);
    return data.status === "COMPLETED" ? data : null;
  });
  const urls = (done.generated as string[] | undefined) ?? [];
  return { response: { task_id: taskId, generated: urls }, media: urls.map((url) => ({ url, ext: extOfUrl(url) })) };
}

async function callTopaz(req: ModelRequest, io: ModelIO): Promise<ProviderResult> {
  const key = await need(io, "topaz");
  const form = newForm();
  for (const [name, value] of Object.entries({ output_format: "png", ...(req.model ? { model: req.model } : {}), ...req.params })) form.append(name, String(value));
  form.append("image", newBlob(req.images[0]!.bytes, req.images[0]!.mediaType), "input.png");
  const response = await io.fetch("https://api.topazlabs.com/image/v1/enhance", { method: "POST", headers: { "X-API-Key": key, Accept: "image/png" }, body: form });
  if (!response.ok) throw new Error(`${NAME}: Topaz answered HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { response: { bytes: bytes.length }, media: [{ bytes, ext: "png" }] };
}

/** Deterministic and local: echoes what it was asked and writes one JSON file, so graphs and tests have something real to read. */
function callMock(req: ModelRequest, key: string): ProviderResult {
  const response = { mock: true, provider: "mock", model: req.model, inputs: req.inputs, params: req.params, images: req.images.map((i) => i.hash), key };
  return { response, media: [{ bytes: encodeText(JSON.stringify(response, null, 2)), ext: "json" }] };
}

async function save(provider: ProviderResult, key: string, mode: ModelMode, io: ModelIO): Promise<string[]> {
  const folder = mode.folder.replace(/\/+$/, "");
  const files: string[] = [];
  for (const [index, item] of provider.media.entries()) {
    let bytes = item.bytes;
    if (!bytes) {
      const got = await io.fetch(item.url!);
      if (!got.ok) throw new Error(`${NAME}: could not download the result (HTTP ${got.status}) from ${hostOf(item.url!)}.`);
      bytes = new Uint8Array(await got.arrayBuffer());
    }
    const path = `${folder}/${key.slice(0, 12)}-${index + 1}.${item.ext}`;
    await io.writeFile(path, bytes);
    files.push(path);
  }
  return files;
}

export async function runModel(req: ModelRequest, mode: ModelMode, io: ModelIO): Promise<ModelOutcome> {
  checkRequest(req, mode.cacheMode);
  const key = await cacheKey(req);
  const code = await approvalCode(key);
  const est = estimate(req);
  const label = `${req.provider}${req.model ? ` ${req.model}` : ""}`;
  const info = { provider: req.provider, model: req.model, key: key.slice(0, 12), estimateUsd: est.usd, approvalCode: code };

  if (mode.cacheMode !== "rebuild") {
    const hit = await io.cacheGet(key);
    if (hit) {
      const entry = JSON.parse(hit) as { response: Record<string, unknown>; files: string[] };
      const present = await Promise.all(entry.files.map((f) => io.exists(f)));
      if (present.every(Boolean)) {
        return { report: `${label}: cached result reused, no call, no cost (key ${key.slice(0, 12)}).`, code, called: false, result: entry.response, files: entry.files, cache: { ...info, state: "hit" } };
      }
    }
  }
  if (mode.cacheMode === "read-only") {
    throw new Error(`${NAME}: cacheMode is read-only and nothing is cached for this call (key ${key.slice(0, 12)}). Set cacheMode to auto to make it.`);
  }

  const free = req.provider === "mock";
  if (!free && (!mode.enabled || mode.approve.trim() !== code)) {
    const why = !mode.enabled ? "enabled is off" : mode.approve.trim() ? "approve does not match this call" : "approve is empty";
    return {
      report: `${label} NOT called (${why}). Estimate: ${usd(est)} (${est.basis}). Approval code: ${code}. To run it: set enabled on and approve to ${code}. Cache key ${key.slice(0, 12)}, nothing cached.`,
      code, called: false, result: {}, files: [], cache: { ...info, state: mode.enabled ? "unapproved" : "off" },
    };
  }

  const started = io.now();
  if (req.provider === "mock" && (mode.mockLatencyMs ?? 0) > 0) await io.sleep(mode.mockLatencyMs!);
  const provider = req.provider === "mock" ? callMock(req, key)
    : req.provider === "fal" ? await callFal(req, mode, io)
    : req.provider === "gemini" ? await callGemini(req, io)
    : req.provider === "magnific" ? await callMagnific(req, mode, io)
    : await callTopaz(req, io);
  const files = await save(provider, key, mode, io);
  await io.cachePut(key, JSON.stringify({ response: provider.response, files }));
  const seconds = Math.round((io.now() - started) / 100) / 10;
  return {
    report: `${label} ${free ? "computed locally" : "CALLED"} in ${seconds} s: ${files.length} file${files.length === 1 ? "" : "s"}. ${free ? "No cost." : `Estimate ${usd(est)}.`} Cache key ${key.slice(0, 12)}; a re-cook reuses it.`,
    code, called: !free, result: provider.response, files, cache: { ...info, state: "computed" },
  };
}
