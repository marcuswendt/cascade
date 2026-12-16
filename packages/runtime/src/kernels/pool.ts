import type { BandKernel, BandResult } from "./types.js";

/**
 * Band kernels on worker threads: the runtime's one way to take a pure,
 * per-pixel CPU loop off the main thread.
 *
 * A pure image node (capabilities `assets` at most, no `runStage`) writes its
 * pixel loop as a `BandKernel` in a module of its own (see
 * `builtins/image/noiseKernel.ts`), describes it with `bandKernel(...)`, and
 * its `execute` calls `runBandKernel(...)`. The pool splits the image into row
 * bands, runs them on `worker_threads` workers, and joins the bands into one
 * RGBA buffer. Where there is no worker (a browser, a small image, one CPU
 * lane, a build that does not ship the worker file, `CASCADE_KERNEL_WORKERS=0`)
 * the same kernel runs on the calling thread, so the bytes are the same.
 *
 * Node only; the Studio bundle never starts a worker (`workerSupport` is null
 * there and no `node:` module is bundled: they are imported by a variable).
 * Sizing: `CASCADE_KERNEL_WORKERS`, else the CPU lane count (`CASCADE_CPU_LANES`
 * or the lanes a render worker pinned), else `min(8, cpus - 1)`; fewer than 2
 * means no workers. Memory: a worker holds one band of output at a time and
 * hands it over by transfer, so peak extra memory is about one image across
 * all workers however many nodes are waiting. Workers are unref'd while idle
 * and the process exits without a shutdown call; `shutdownKernelPool()` is for
 * tests and long-lived hosts.
 */

// This package compiles without Node's or the DOM's types; these are the few globals the pool reads.
declare class URL {
  constructor(url: string, base?: string | URL);
  readonly href: string;
  readonly protocol: string;
}
declare const process: { readonly versions?: { readonly node?: string }; readonly env: Record<string, string | undefined> } | undefined;
declare global {
  interface ImportMeta {
    url: string;
  }
}

export interface BandKernelRef<P> {
  /** The kernel module a worker imports (`undefined` runs in thread only). */
  readonly module: URL | undefined;
  /** The export in that module. */
  readonly name: string;
  /** The same function, for the calling thread. */
  readonly run: BandKernel<P>;
}

/** `new URL("./<file>.js", base)` without the literal form bundlers rewrite as an asset. */
export function siblingModule(base: string, file: string): URL {
  return new URL(`./${file}.js`, base);
}

export function bandKernel<P>(module: URL | undefined, name: string, run: BandKernel<P>): BandKernelRef<P> {
  return { module, name, run };
}

export interface BandJob<P> {
  readonly kernel: BandKernelRef<P>;
  readonly props: P;
  readonly width: number;
  readonly height: number;
  readonly signal?: { readonly aborted: boolean; readonly reason?: unknown };
  /** Images smaller than this stay on the calling thread (default 1 MP: a worker starts in about 40 ms). */
  readonly minPixels?: number;
  /**
   * The image a filter kernel reads, 8-bit RGBA, `width * height * 4` bytes. Each band
   * is handed only its own rows (a copy, transferred to the worker); never written to.
   */
  readonly input?: Uint8ClampedArray;
}

/** The input rows `[y0, y1)` of a job: a view on the calling thread, a copy of its own for a worker. */
function bandInput(job: BandJob<unknown>, y0: number, y1: number, copy: boolean): Uint8ClampedArray | undefined {
  if (!job.input) return undefined;
  const rows = job.input.subarray(y0 * job.width * 4, y1 * job.width * 4);
  return copy ? rows.slice() : rows;
}

const DEFAULT_MIN_PIXELS = 1 << 20;
const POOL_KEY = "__cascadeKernelPool";

/** Rows `[start, end)` of `parts` bands over `height` rows: sizes differ by at most one, none is empty. */
export function splitBands(height: number, parts: number): [number, number][] {
  const count = Math.max(1, Math.min(Math.floor(parts), height));
  const base = Math.floor(height / count);
  const extra = height % count;
  const bands: [number, number][] = [];
  let start = 0;
  for (let i = 0; i < count; i++) {
    const end = start + base + (i < extra ? 1 : 0);
    bands.push([start, end]);
    start = end;
  }
  return bands;
}

/** How many workers this process runs kernels on; below 2 means none. */
export function kernelWorkerCount(env: Record<string, string | undefined> = typeof process === "undefined" ? {} : process.env, cpus = 0): number {
  const integer = (value: string | undefined): number | null => {
    const n = Number(value);
    return value !== undefined && value !== "" && Number.isInteger(n) && n >= 0 ? n : null;
  };
  const own = integer(env.CASCADE_KERNEL_WORKERS);
  if (own !== null) return own;
  const lanes = integer(env.CASCADE_CPU_LANES);
  if (lanes !== null && lanes >= 1) return lanes;
  const pinned = (globalThis as Record<string, unknown>).__cascadeCpuLanes;
  if (typeof pinned === "number") return pinned;
  return Math.max(1, Math.min(8, cpus - 1));
}

interface WorkerSupport {
  readonly Worker: new (url: URL) => WorkerLike;
  readonly cpus: number;
  readonly exists: (url: URL) => boolean;
  readonly workerUrl: URL;
}

interface WorkerLike {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
  on(event: string, listener: (value: never) => void): unknown;
  ref(): void;
  unref(): void;
  terminate(): Promise<number>;
}

let support: Promise<WorkerSupport | null> | null = null;

function workerSupport(): Promise<WorkerSupport | null> {
  support ??= (async () => {
    if (typeof process === "undefined" || !process.versions?.node) return null;
    try {
      const specifier = (name: string): string => `node:${name}`;
      const [threads, os, fs, url] = await Promise.all([
        import(/* @vite-ignore */ specifier("worker_threads")),
        import(/* @vite-ignore */ specifier("os")),
        import(/* @vite-ignore */ specifier("fs")),
        import(/* @vite-ignore */ specifier("url")),
      ]);
      const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
      return {
        Worker: threads.Worker,
        cpus,
        exists: (file: URL) => file.protocol === "file:" && fs.existsSync(url.fileURLToPath(file)),
        workerUrl: siblingModule(import.meta.url, "kernelWorker"),
      };
    } catch {
      return null;
    }
  })();
  return support;
}

interface Pending {
  readonly id: number;
  readonly job: BandJob<unknown>;
  readonly y0: number;
  readonly y1: number;
  readonly resolve: (data: Uint8ClampedArray) => void;
  readonly reject: (error: Error) => void;
}

interface Slot {
  readonly worker: WorkerLike;
  current: Pending | null;
  closed: boolean;
}

class KernelPool {
  private readonly slots = new Set<Slot>();
  private readonly queue: Pending[] = [];
  private nextId = 1;

  constructor(private readonly support: WorkerSupport, private readonly size: number) {}

  run(job: BandJob<unknown>, y0: number, y1: number): Promise<Uint8ClampedArray> {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, job, y0, y1, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const task = this.queue[0]!;
      if (task.job.signal?.aborted) {
        this.queue.shift();
        task.reject(abortError(task.job.signal));
        continue;
      }
      let slot = [...this.slots].find((candidate) => !candidate.current && !candidate.closed);
      if (!slot && this.slots.size < this.size) slot = this.spawn();
      if (!slot) return;
      this.queue.shift();
      slot.current = task;
      slot.worker.ref();
      const { job } = task;
      const input = bandInput(job, task.y0, task.y1, true);
      slot.worker.postMessage(
        {
          id: task.id,
          module: job.kernel.module!.href,
          name: job.kernel.name,
          task: { props: job.props, width: job.width, height: job.height, y0: task.y0, y1: task.y1, ...(input ? { input } : {}) },
        },
        input ? [input.buffer] : [],
      );
    }
  }

  private spawn(): Slot {
    const worker = new this.support.Worker(this.support.workerUrl);
    const slot: Slot = { worker, current: null, closed: false };
    worker.unref();
    const finish = (settle: (task: Pending) => void): void => {
      const task = slot.current;
      slot.current = null;
      if (task) settle(task);
    };
    worker.on("message", ((message: { id: number; data?: Uint8ClampedArray; error?: { message: string; stack?: string; name?: string } }) => {
      finish((task) => {
        if (message.error) task.reject(rebuild(message.error));
        else task.resolve(message.data!);
      });
      worker.unref();
      this.pump();
    }) as never);
    const lost = (reason: Error): void => {
      if (slot.closed) return;
      slot.closed = true;
      this.slots.delete(slot);
      finish((task) => task.reject(reason));
      void worker.terminate();
      this.pump();
    };
    worker.on("error", ((error: Error) => lost(error)) as never);
    worker.on("exit", ((code: number) => lost(new Error(`kernel worker exited with code ${code}`))) as never);
    this.slots.add(slot);
    return slot;
  }

  async shutdown(): Promise<void> {
    const slots = [...this.slots];
    this.slots.clear();
    for (const task of this.queue.splice(0)) task.reject(new Error("kernel pool shut down"));
    await Promise.all(slots.map((slot) => {
      slot.closed = true;
      slot.current?.reject(new Error("kernel pool shut down"));
      slot.current = null;
      return slot.worker.terminate();
    }));
  }
}

function abortError(signal: { readonly reason?: unknown }): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}

function rebuild(error: { message: string; stack?: string; name?: string }): Error {
  const rebuilt = new Error(error.message);
  if (error.name) rebuilt.name = error.name;
  if (error.stack) rebuilt.stack = error.stack;
  return rebuilt;
}

interface PoolHolder {
  pool: KernelPool;
  size: number;
}

function pool(supportInfo: WorkerSupport, size: number): KernelPool {
  const holder = (globalThis as Record<string, unknown>)[POOL_KEY] as PoolHolder | undefined;
  if (holder && holder.size === size) return holder.pool;
  if (holder) void holder.pool.shutdown();
  const created = new KernelPool(supportInfo, size);
  (globalThis as Record<string, unknown>)[POOL_KEY] = { pool: created, size } satisfies PoolHolder;
  return created;
}

/** Stop every worker and forget the pool; the next job starts a new one. */
export async function shutdownKernelPool(): Promise<void> {
  const holder = (globalThis as Record<string, unknown>)[POOL_KEY] as PoolHolder | undefined;
  (globalThis as Record<string, unknown>)[POOL_KEY] = undefined;
  await holder?.pool.shutdown();
}

function runHere<P>(job: BandJob<P>, y0: number, y1: number): BandResult {
  const input = bandInput(job as BandJob<unknown>, y0, y1, false);
  return job.kernel.run({ props: job.props, width: job.width, height: job.height, y0, y1, ...(input ? { input } : {}) });
}

/**
 * The image as 8-bit RGBA, `width * height * 4` bytes, the kernel's rows
 * joined in order. Rejects when the kernel throws (the worker's message and
 * stack come back as an `Error`), when the worker dies, or when `signal` aborts
 * before a band starts.
 */
export async function runBandKernel<P>(job: BandJob<P>): Promise<Uint8ClampedArray> {
  const { width, height, kernel } = job;
  const big = width * height >= (job.minPixels ?? DEFAULT_MIN_PIXELS);
  const info = big && kernel.module ? await workerSupport() : null;
  const size = info ? kernelWorkerCount(process?.env ?? {}, info.cpus) : 0;
  if (!info || size < 2 || !info.exists(info.workerUrl) || !info.exists(kernel.module!)) {
    if (job.signal?.aborted) throw abortError(job.signal);
    return runHere(job, 0, height).data;
  }
  const bands = splitBands(height, size);
  const running = pool(info, size);
  const parts = await Promise.all(bands.map(([y0, y1]) => running.run(job as BandJob<unknown>, y0, y1)));
  const joined = new Uint8ClampedArray(width * height * 4);
  bands.forEach(([y0], index) => joined.set(parts[index]!, y0 * width * 4));
  return joined;
}
