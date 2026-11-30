import { Annotation } from './Annotation.js';
import type { GraphHost } from '../graphHost.js';
import type { Node } from '../Node.js';

export class TextAnnotation extends Annotation {
  content?: string;

  constructor(id: string, graph: GraphHost<Node>) {
    super(id, 'Text', graph);
  }
}
