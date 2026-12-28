/** Big boxes through the volume mesher. Each file runs beside the others; level-mesh-box-large.test.mjs has other sizes. */
import { test } from "node:test";
import { checkBox } from "./levelMeshFixtures.mjs";

for (const divisions of [100, 120, 128, 160])
  test(`a box of any size, flat sides exact: ${divisions}`, () => checkBox(divisions));
