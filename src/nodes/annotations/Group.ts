import { Annotation } from './Annotation.js';
import type { GraphHost } from '../graphHost.js';
import type { Node } from '../Node.js';

export class GroupAnnotation extends Annotation {
  constructor(id: string, graph: GraphHost<Node>) {
    super(id, 'Group', graph);
  }
}
