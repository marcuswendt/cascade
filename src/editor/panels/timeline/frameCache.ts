/**
 * The Timeline's frame cache: cooked frames kept as pictures, as Houdini does.
 *
 * Both playback modes fill it, and a frame that is in it plays without a
 * cook, so once the range is full playback runs at the set fps however slow
 * the graph is. Any change to the graph clears it (`clear`), and so does a
 * different node or output on display (`source`).
 *
 * The cache knows nothing about pictures beyond their size in bytes and how
 * to free them, which keeps it testable without a canvas.
 *
 * `generation` is how a cook that was running when the cache was cleared is
 * kept out of it: the cook takes the generation when it starts, and `set`
 * refuses an entry from an older one, because that picture shows the graph
 * as it was before the edit.
 */

export interface CachedFrame<T> {
  value: T;
  bytes: number;
}

export interface FrameSpan {
  start: number;
  end: number;
}

/** A gigabyte of pictures: about 120 frames at 1920x1080, RGBA. */
export const DEFAULT_CACHE_BYTES = 1024 * 1024 * 1024;

export class FrameCache<T> {
  private frames = new Map<number, CachedFrame<T>>();
  private _generation = 0;
  private _bytes = 0;
  private _source: string | null = null;

  constructor(
    private readonly dispose: (value: T) => void = () => {},
    readonly maxBytes = DEFAULT_CACHE_BYTES,
  ) {}

  get generation(): number { return this._generation; }
  get size(): number { return this.frames.size; }
  get bytes(): number { return this._bytes; }
  /** True once a frame has been refused for want of room. */
  full = false;

  /** What is on display (`node:output`). A different one clears the cache. */
  source(key: string | null): void {
    if (key === this._source) return;
    this._source = key;
    this.clear();
  }

  has(frame: number): boolean {
    return this.frames.has(frame);
  }

  get(frame: number): T | undefined {
    return this.frames.get(frame)?.value;
  }

  /**
   * Keeps `value` for `frame` if it was cooked in the current generation and
   * there is room. Returns whether it was kept; a refused value is disposed.
   */
  set(frame: number, value: T, bytes: number, generation = this._generation): boolean {
    if (generation !== this._generation) {
      this.dispose(value);
      return false;
    }
    const previous = this.frames.get(frame);
    const after = this._bytes - (previous?.bytes ?? 0) + bytes;
    if (after > this.maxBytes) {
      this.full = true;
      this.dispose(value);
      return false;
    }
    if (previous) this.dispose(previous.value);
    this.frames.set(frame, { value, bytes });
    this._bytes = after;
    return true;
  }

  /** Forgets every frame and starts a new generation. */
  clear(): void {
    for (const entry of this.frames.values()) this.dispose(entry.value);
    this.frames.clear();
    this._bytes = 0;
    this.full = false;
    this._generation += 1;
  }

  /** Whether every frame from `start` to `end` is cached. */
  complete(start: number, end: number): boolean {
    if (this.frames.size < end - start + 1) return false;
    for (let frame = start; frame <= end; frame++) if (!this.frames.has(frame)) return false;
    return true;
  }

  /** The cached frames inside `start`..`end` as runs, for the Timeline's bar. */
  spans(start: number, end: number): FrameSpan[] {
    const spans: FrameSpan[] = [];
    let open: FrameSpan | null = null;
    for (let frame = start; frame <= end; frame++) {
      if (this.frames.has(frame)) {
        if (open) open.end = frame;
        else spans.push(open = { start: frame, end: frame });
      } else open = null;
    }
    return spans;
  }
}
