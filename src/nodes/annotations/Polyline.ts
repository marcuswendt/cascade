import { Annotation } from './Annotation.js';
import type { GraphHost } from '../graphHost.js';
import type { Node } from '../Node.js';

export class PolylineAnnotation extends Annotation {
  points?: { x: number; y: number }[];

  constructor(id: string, graph: GraphHost<Node>) {
    super(id, 'Polyline', graph);
  }
}
