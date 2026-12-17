/**
 * The `cascade.core.*` nodes authored as definition-v1, registered for Studio.
 *
 * Marcus hit the gap this closes: *"Failed to load default graph: Unknown
 * Cascade node type: cascade.core.Time"*. `geo` and `pop` both call
 * `registerDefinitionNodes`; `core` never did, because when the adapter was
 * written every core node was a hand-written class. Four are not.
 *
 * **`cascade.core.Camera` had the same fault from the day it was written**, and
 * nothing caught it: it exists, it typechecks, it has tests, and no saved graph
 * had used it in Studio yet. A capability that is present but not reachable —
 * the shape this project keeps rediscovering.
 *
 * Null, Random, Remap, Merge and Select were hand-written classes that twinned
 * these definitions; the same ids (`cascade.core.Null` and so on) now resolve
 * here, so saved graphs load unchanged. Switch, Subnet, Input, Output and
 * Freeze stay classes: Switch greys its inactive wires, and the rest wait for
 * the subnet transaction work.
 */
import {
  cameraRegistration,
  feedbackRegistration,
  cacheRegistration,
  frozenRegistration,
  lookRegistration,
  mergeRegistration,
  nullRegistration,
  packRegistration,
  pickRegistration,
  previousRegistration,
  randomRegistration,
  remapRegistration,
  selectRegistration,
  threadRegistration,
  timeRegistration,
} from '../../../packages/runtime/src/builtins/core/index.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';

registerDefinitionNodes([
  cameraRegistration,
  timeRegistration,
  feedbackRegistration,
  previousRegistration,
  pickRegistration,
  packRegistration,
  frozenRegistration,
  lookRegistration,
  cacheRegistration,
  nullRegistration,
  randomRegistration,
  remapRegistration,
  mergeRegistration,
  selectRegistration,
  threadRegistration,
]);
