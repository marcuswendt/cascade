/**
 * What a container holds the moment it is added.
 *
 * An empty For Each fails its first cook, so every surface that adds one (the
 * CLI, the MCP server, Studio's menu) starts it from this list: a Piece wired
 * to an Output, which returns the geometry unchanged until a node goes between.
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

/** The nodes and wires a new container of this module starts with, if any. */
export function startingContents(moduleId: string): StartingContents | undefined {
  return moduleId === "cascade.geo.ForEach" ? FOR_EACH : undefined;
}
