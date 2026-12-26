/**
 * Errors between threads. `postMessage` keeps only an error's message and drops
 * its class and fields, so an error is sent as plain data and made again.
 */
import type { Diagnostic } from "@cascade/contracts";
import { CascadeRuntimeError, LoopPassError } from "./error.js";

/** An error as plain data. */
export interface CrossingError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly code?: string | number;
  /** `CascadeRuntimeError` only. */
  readonly diagnostics?: readonly Diagnostic[];
  /** `LoopPassError` only, with the piece or step it failed on. */
  readonly nodeId?: string;
  readonly index?: number;
  readonly cause?: CrossingError;
  /** What was thrown was not an error: its text is the message. */
  readonly thrown?: true;
}

/** Causes further down than this are left out, which also ends a circle of them. */
const MAX_CAUSES = 8;

export function packError(error: unknown, depth = 0): CrossingError {
  if (!(error instanceof Error)) return { name: "Error", message: String(error), thrown: true };
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
    // Through JSON: a diagnostic is plain data, and anything else in one would stop the message.
    ...(error instanceof CascadeRuntimeError ? { diagnostics: JSON.parse(JSON.stringify(error.diagnostics)) as Diagnostic[] } : {}),
    ...(error instanceof LoopPassError ? { nodeId: error.nodeId, index: error.index } : {}),
    ...(cause === undefined || depth >= MAX_CAUSES ? {} : { cause: packError(cause, depth + 1) }),
  };
}

/** The same class as was packed for the runtime's own errors and the standard ones, else an `Error` with the name. */
export function unpackError(packed: CrossingError): unknown {
  if (packed.thrown) return packed.message;
  const cause = packed.cause && unpackError(packed.cause);
  const error = make(packed, cause);
  const fields: Record<string, unknown> = { stack: packed.stack };
  if (error.name !== packed.name) fields.name = packed.name;
  if (packed.code !== undefined && !(error instanceof CascadeRuntimeError)) fields.code = packed.code;
  if (packed.cause && !(error instanceof LoopPassError)) fields.cause = cause;
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) Object.defineProperty(error, name, { value, configurable: true, writable: true });
  return error;
}

const STANDARD = { TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError };

function make({ name, message, diagnostics, code, nodeId, index }: CrossingError, cause: unknown): Error {
  if (diagnostics) return new CascadeRuntimeError(String(code), diagnostics, message);
  if (nodeId !== undefined) return new LoopPassError(message, nodeId, cause, index);
  return new (Object.hasOwn(STANDARD, name) ? STANDARD[name as keyof typeof STANDARD] : Error)(message);
}
