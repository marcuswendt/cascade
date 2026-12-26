import type { Diagnostic } from "@cascade/contracts";

export class CascadeRuntimeError extends Error {
  readonly name = "CascadeRuntimeError";
  constructor(
    readonly code: string,
    readonly diagnostics: readonly Diagnostic[],
    message = diagnostics[0]?.message ?? code,
  ) {
    super(message);
  }
}

/**
 * A node's failure inside a loop pass, naming that node and the piece or step
 * it failed on. Only the innermost node names itself: a loop inside a loop
 * passes the error up unchanged rather than wrapping it again. The run puts
 * `nodeId` on its diagnostic as `path`.
 */
export class LoopPassError extends Error {
  readonly name = "LoopPassError";
  constructor(message: string, readonly nodeId: string, cause: unknown, readonly index?: number) {
    super(message);
    (this as { cause?: unknown }).cause = cause;
  }
}
