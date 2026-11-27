/**
 * The `cascade.gen.*` nodes, registered for Studio. Optional library: a project
 * declares it in `cascade.json` `libraries`; `cascade check` refuses a graph that
 * uses it undeclared. Both nodes are server nodes (network, files, shell), so
 * they cook in the CLI and the agent hosts, not in the browser.
 */
import { genNodeRegistrations } from '../../../packages/runtime/src/builtins/gen/index.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';

registerDefinitionNodes(genNodeRegistrations, {});
