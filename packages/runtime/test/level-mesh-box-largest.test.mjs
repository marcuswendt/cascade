/** Big boxes through the volume mesher. Each file runs beside the others; level-mesh-box.test.mjs has other sizes. */
import { test } from "node:test";
import { checkBox } from "./levelMeshFixtures.mjs";

for (const divisions of [240])
  test(`a box of any size, flat sides exact: ${divisions}`, () => checkBox(divisions));
