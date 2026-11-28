import type {
  CascadeAbortSignal,
  Diagnostic,
  ShellCapability,
  ShellRunOptions,
} from "@cascade/contracts";

export class MutableAbortSignal implements CascadeAbortSignal {
  aborted = false;
  reason?: unknown;
  private readonly listeners = new Set<() => void>();
  constructor(private readonly report: (diagnostic: Diagnostic) => void) {}
  addEventListener(
    _type: "abort",
    listener: () => void,
    options?: { once?: boolean },
  ): void {
    if (this.aborted) this.call(listener);
    else if (options?.once) {
      const once = () => {
        this.listeners.delete(once);
        listener();
      };
      this.listeners.add(once);
    } else this.listeners.add(listener);
  }
  removeEventListener(_type: "abort", listener: () => void): void {
    this.listeners.delete(listener);
  }
  abort(reason?: unknown): void {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason;
    for (const listener of [...this.listeners]) this.call(listener);
    this.listeners.clear();
  }
  private call(listener: () => void): void {
    try {
      listener();
    } catch (error) {
      this.report({
        phase: "run",
        code: "runtime/abort-listener-failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function bindShellToRun(
  shell: ShellCapability | undefined,
  runSignal: CascadeAbortSignal,
): ShellCapability | undefined {
  if (!shell) return undefined;
  const options = (value?: ShellRunOptions): ShellRunOptions => ({
    ...value,
    signal: combineAbortSignals(runSignal, value?.signal),
  });
  return Object.freeze({
    run: (command: string, args?: readonly string[], value?: ShellRunOptions) =>
      shell.run(command, args, options(value)),
    runJson: <T = unknown>(command: string, args?: readonly string[], value?: ShellRunOptions) =>
      shell.runJson<T>(command, args, options(value)),
  });
}

function combineAbortSignals(
  first: CascadeAbortSignal,
  second?: CascadeAbortSignal,
): CascadeAbortSignal {
  if (!second || first === second) return first;
  const wrappers = new Map<() => void, () => void>();
  return {
    get aborted() { return first.aborted || second.aborted; },
    get reason() { return first.aborted ? first.reason : second.reason; },
    addEventListener(_type, listener, options) {
      if (first.aborted || second.aborted) {
        listener();
        return;
      }
      const wrapped = () => {
        first.removeEventListener("abort", wrapped);
        second.removeEventListener("abort", wrapped);
        wrappers.delete(listener);
        listener();
      };
      wrappers.set(listener, wrapped);
      first.addEventListener("abort", wrapped, options);
      second.addEventListener("abort", wrapped, options);
    },
    removeEventListener(_type, listener) {
      const wrapped = wrappers.get(listener);
      if (!wrapped) return;
      first.removeEventListener("abort", wrapped);
      second.removeEventListener("abort", wrapped);
      wrappers.delete(listener);
    },
  };
}
