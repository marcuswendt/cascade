import { Annotation } from './Annotation.js';
import type { GraphHost } from '../graphHost.js';
import type { Node } from '../Node.js';

export class ImageAnnotation extends Annotation {
  src?: string;

  constructor(id: string, graph: GraphHost<Node>) {
    super(id, 'Image', graph);
  }
}
