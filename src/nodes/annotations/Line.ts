import { Annotation } from './Annotation.js';
import type { GraphHost } from '../graphHost.js';
import type { Node } from '../Node.js';
import { pickLink, type LinkMark } from '../../../packages/contracts/src/link.js';

export class LineAnnotation extends Annotation {
  endPosition?: { x: number; y: number };
  // The Link module (packages/contracts/src/link.ts): all optional.
  from?: string;
  to?: string;
  label?: string;
  mark?: LinkMark;

  constructor(id: string, graph: GraphHost<Node>) {
    super(id, 'Line', graph);
  }

  /** Copy the Link fields of serialized or pasted data onto this line. */
  readLink(data: Readonly<Record<string, unknown>>): void {
    Object.assign(this, pickLink(data));
  }
}
