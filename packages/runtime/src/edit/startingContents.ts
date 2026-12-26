/**
 * What a container holds, and what a Loop comes with, the moment it is added.
 *
 * An empty For Each or Feedback fails its first cook, so every surface
 * that adds one (the CLI, the MCP server, Studio's menu) starts it from this
 * list: a Piece (Previous in a Feedback) wired to an Output, which returns what
 * came in unchanged until a node goes between.
 * A Loop is refused without its Loop End, so it comes with its whole block the
 * same way.
 */

import { OUTPUT, type JsonObject } from "./document.js";
import type { Point } from "./layout.js";

export interface StartingNode {
  /** The node's id is the container's id, a dash, and this. */
  readonly suffix: string;
  readonly module: string;
  readonly position: Point;
  readonly props?: JsonObject;
}

export interface StartingWire {
  readonly from: { readonly suffix: string; readonly port: string; readonly index: number };
  readonly to: { readonly suffix: string; readonly port: string; readonly index: number };
}

export interface StartingContents {
  readonly nodes: readonly StartingNode[];
  readonly wires: readonly StartingWire[];
}

const FOR_EACH: StartingContents = {
  nodes: [
    { suffix: "piece", module: "cascade.geo.Piece", position: { x: 0, y: 0 } },
    // Two flow steps down, so the first node put between them fits.
    {
      suffix: "out",
      module: OUTPUT,
      position: { x: 0, y: 380 },
      props: { outputIndex: 0, outputName: "", dataType: "geometry" },
    },
  ],
  wires: [{ from: { suffix: "piece", port: "geometry", index: 0 }, to: { suffix: "out", port: "input", index: 0 } }],
};

const FEEDBACK: StartingContents = {
  nodes: [
    { suffix: "previous", module: "cascade.core.Previous", position: { x: 0, y: 0 } },
    { suffix: "out", module: OUTPUT, position: { x: 0, y: 380 }, props: { outputIndex: 0, outputName: "", dataType: "any" } },
  ],
  wires: [{ from: { suffix: "previous", port: "value", index: 0 }, to: { suffix: "out", port: "input", index: 0 } }],
};

/** The suffix that stands for the added node itself, in `startingCompanions`. */
export const ADDED = "";

/** The space between rows and columns where the nodes are put. The CLI's, unless Studio passes its own. */
const SPACING: Point = { x: 260, y: 190 };

const loop = ({ x, y }: Point): StartingContents => ({
  nodes: [
    // One row is left free for the first body node. The Piece is to the left, so the wire that
    // pairs Loop and Loop End misses it and its name, and crosses no other wire.
    { suffix: "piece", module: "cascade.geo.LoopPiece", position: { x: -x, y } },
    { suffix: "end", module: "cascade.geo.LoopEnd", position: { x: 0, y: 3 * y } },
  ],
  wires: [
    { from: { suffix: ADDED, port: "loop", index: 0 }, to: { suffix: "piece", port: "loop", index: 0 } },
    { from: { suffix: "piece", port: "geometry", index: 0 }, to: { suffix: "end", port: "geometry", index: 0 } },
    { from: { suffix: ADDED, port: "loop", index: 0 }, to: { suffix: "end", port: "loop", index: 1 } },
  ],
});

/**
 * The nodes added beside a new node of this module, on the same canvas, and
 * the wires that join them to it. Positions are offsets from the added node.
 */
export function startingCompanions(moduleId: string, spacing = SPACING): StartingContents | undefined {
  return moduleId === "cascade.geo.Loop" ? loop(spacing) : undefined;
}

/** The nodes and wires a new container of this module starts with, if any. */
export function startingContents(moduleId: string): StartingContents | undefined {
  if (moduleId === "cascade.geo.ForEach") return FOR_EACH;
  return moduleId === "cascade.core.Feedback" ? FEEDBACK : undefined;
}
