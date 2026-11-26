/**
 * The core library's hand-written class map and metadata, with no source text
 * beside it. Null, Random, Remap, Merge and Select are definition-v1 nodes now
 * (`definitions.ts`); what stays here has Studio behaviour a definition cannot
 * express yet (Switch greys its inactive wires; Subnet, Input, Output and
 * Freeze wait for the subnet transaction work).
 *
 * Split from `index.ts` because that imports every node's source with Vite's
 * `?raw` for Studio's code viewer, and a Node host cannot resolve that. The
 * classes are what a Node host needs.
 */
import type { NodeClass } from '@/utils/nodeTypeUtils';

import { SwitchNode, nodeMetadata as switchMetadata } from './nodes/SwitchNode.js';
import { SubnetNode, nodeMetadata as subnetMetadata } from './nodes/SubnetNode.js';
import { InputNode, nodeMetadata as inputMetadata } from './nodes/InputNode.js';
import { OutputNode, nodeMetadata as outputMetadata } from './nodes/OutputNode.js';
import { FreezeNode, nodeMetadata as freezeMetadata } from './nodes/FreezeNode.js';

/** All core node metadata, in one list. */
export const nodeMetadataList = [
  switchMetadata,
  subnetMetadata,
  inputMetadata,
  outputMetadata,
  freezeMetadata
];

/** Node class registry: type -> class constructor. */
export const coreNodeClasses: Record<string, NodeClass> = {
  'Switch': SwitchNode,
  'Subnet': SubnetNode,
  'Input': InputNode,
  'Output': OutputNode,
  'Freeze': FreezeNode,
};
