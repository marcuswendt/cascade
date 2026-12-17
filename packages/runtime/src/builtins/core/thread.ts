import type { NodeDefinition, NodeExecutionContext } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";

/**
 * `cascade.core.Thread` — one line of work on a canvas: what went in, what
 * came out.
 *
 * Built 2026-12-17 for Canvas mode (Canvas Step 0), where a board in a
 * `.cascade` file lays out a project's threads beside its notes and
 * references. Nothing here is specific to that use: a thread is anything that
 * takes material and hands back results, worked by someone (or something)
 * outside the graph — an agent thread, a person, a render farm job.
 *
 * - **In** (`in`, variadic): what the thread is given. Wire briefs, references
 *   or another thread's Out into it, one wire per item.
 * - **Out** (`out`): what the thread produced, as a list. The graph does not do
 *   the work; whoever does records the results in the `out` prop (a host
 *   writes them, or an author pastes them), and the node passes them on, so a
 *   downstream thread or node reads them like any other value.
 * - `thread` names the thread (Cairn: the agent's thread id), so a host can
 *   find it; `title` is what a canvas shows.
 * - `given` passes In on as a list, unconnected entries dropped, so a host
 *   reading the cooked graph sees what each thread was handed.
 */
const threadDefinition = {
  apiVersion: 1,
  runsOn: "portable",
  label: "Thread",
  description:
    "One line of work: In is what it is given, Out is what it produced. The work happens outside the graph; its results are recorded in `out` and passed on.",
  category: "data",
  tags: ["thread", "agent", "task", "work", "canvas", "board", "in", "out"],
  icon: "Spool",
  inputs: {
    in: {
      kind: "data",
      type: "any",
      variadic: true,
      description: "In: what the thread is given (briefs, references, another thread's Out). One wire per item.",
    },
  },
  outputs: {
    out: { kind: "data", type: "array", description: "Out: what the thread produced, in order (the `out` prop)." },
    given: { kind: "data", type: "array", description: "The In values as a list, unconnected entries dropped." },
    thread: { kind: "data", type: "string", description: "The `thread` id, for a host that follows it." },
  },
  props: {
    thread: {
      type: "string",
      default: "",
      label: "Thread",
      description: "Id of the thread doing the work (in Cairn, the agent's thread id). Empty for a thread not yet started.",
    },
    title: {
      type: "string",
      default: "",
      label: "Title",
      description: "What the thread is for, in a few words; a canvas shows it on the node.",
    },
    out: {
      type: "any",
      default: [],
      label: "Out",
      description: "The thread's results, recorded by whoever does the work. A list; a single value is passed on as a list of one.",
    },
  },
} as const satisfies NodeDefinition;

/** Out as a list: a single recorded value becomes a list of one, nothing becomes []. */
export function threadOut(recorded: unknown): unknown[] {
  if (recorded === null || recorded === undefined) return [];
  return Array.isArray(recorded) ? [...recorded] : [recorded];
}

export function executeThread({ inputs, outputs, props }: NodeExecutionContext<typeof threadDefinition>): void {
  outputs.out.set(threadOut(props.out));
  outputs.given.set(inputs.in.filter((value) => value !== null && value !== undefined));
  outputs.thread.set(props.thread);
}

export const threadRegistration: DefinitionNodeRegistration<typeof threadDefinition> = {
  kind: "definition-v1",
  moduleId: "cascade.core.Thread",
  definition: threadDefinition,
  loadExecute: async () => executeThread,
};
