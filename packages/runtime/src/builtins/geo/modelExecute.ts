import type { NodeExecutionContext } from "@cascade/contracts";
import { emptyGeometry } from "@cascade/contracts";

import { importModel } from "../../geometry/import/index.js";
import type { modelFileDefinition } from "./solidDefinitions.js";

/** The model importer's body, apart from the other solids so only a graph with the node loads the parsers. */
export async function executeModelFile({ props, capabilities, signal, outputs }: NodeExecutionContext<typeof modelFileDefinition>): Promise<void> {
  const path = props.file.trim();
  if (!path) {
    outputs.geometry.set(emptyGeometry(3));
    return;
  }
  const bytes = await capabilities.assets.read({ path }, { signal });
  outputs.geometry.set(importModel(bytes, { weldDistance: props.weldDistance, zUp: props.zUp }));
}
