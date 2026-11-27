/**
 * The `cascade.anim.*` nodes, registered for Studio. Optional library: a project
 * declares it in `cascade.json` `libraries`; `cascade check` refuses a graph that
 * uses it undeclared. Same shape as `math/index.ts`; no capabilities.
 */
import { animNodeRegistrations } from '../../../packages/runtime/src/builtins/anim/index.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';

registerDefinitionNodes(animNodeRegistrations, {});
