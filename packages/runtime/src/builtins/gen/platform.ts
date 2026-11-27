/**
 * The few web-platform globals `cascade.gen.*` uses (fetch, text and base64
 * coding, hashing, timers, the process environment). The runtime compiles with
 * only the ES lib, so they are typed here, narrowly, and read from `globalThis`
 * when called: every server host (Node, Bun) has them.
 */

export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export interface HttpInit { method?: string; headers?: Record<string, string>; body?: string | HttpForm; signal?: unknown }
export interface HttpForm { append(name: string, value: unknown, filename?: string): void }

interface Globals {
  fetch(url: string, init?: HttpInit): Promise<HttpResponse>;
  FormData: new () => HttpForm;
  Blob: new (parts: unknown[], options?: { type?: string }) => unknown;
  TextEncoder: new () => { encode(text: string): Uint8Array };
  TextDecoder: new () => { decode(bytes: Uint8Array): string };
  btoa(text: string): string;
  atob(text: string): string;
  crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } };
  setTimeout(callback: () => void, ms: number): unknown;
  process?: { env?: Record<string, string | undefined> };
  console?: { info(text: string): void };
}
const g = (): Globals => globalThis as unknown as Globals;

export const httpFetch = (url: string, init?: HttpInit) => g().fetch(url, init);
export const newForm = (): HttpForm => new (g().FormData)();
export const newBlob = (bytes: Uint8Array, type: string): unknown => new (g().Blob)([bytes], { type });
export const encodeText = (text: string): Uint8Array => new (g().TextEncoder)().encode(text);
export const decodeText = (bytes: Uint8Array): string => new (g().TextDecoder)().decode(bytes);
export const toBase64 = (text: string): string => g().btoa(text);
export const fromBase64 = (text: string): string => g().atob(text);
export const digest = (data: Uint8Array): Promise<ArrayBuffer> => g().crypto.subtle.digest("SHA-256", data);
export const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => { g().setTimeout(resolve, ms); });
export const processEnv = (): Record<string, string | undefined> => g().process?.env ?? {};
/** Print a line the run trace captures per node (`run --json` data.logs). */
export const logLine = (text: string): void => g().console?.info(text);
export const hostOf = (url: string): string => /^[a-z]+:\/\/([^/]+)/i.exec(url)?.[1] ?? "the provider";
