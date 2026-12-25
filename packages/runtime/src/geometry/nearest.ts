/**
 * Nearest-neighbour search over positions in space: a balanced k-d tree in one
 * index array, the median of each run being its split. Ties go to the lowest
 * element number, so the answer never depends on how the tree was built.
 */

const LEAF = 8;

export interface Neighbour {
  readonly element: number;
  readonly distance: number;
}

export type NearestSearch = (x: number, y: number, z: number, count: number, limit?: number) => Neighbour[];

/** `positions` holds x, y, z per element; `elements` are the ones to search. */
export function nearestSearch(positions: Float64Array, elements: ArrayLike<number>): NearestSearch {
  const order = Int32Array.from(elements);
  const axes = new Uint8Array(order.length);
  const key = (slot: number, axis: number) => positions[order[slot]! * 3 + axis]!;

  function select(from: number, to: number, middle: number, axis: number): void {
    let low = from;
    let high = to - 1;
    while (low < high) {
      const pivot = key((low + high) >> 1, axis);
      let left = low;
      let right = high;
      while (left <= right) {
        while (key(left, axis) < pivot) left += 1;
        while (key(right, axis) > pivot) right -= 1;
        if (left > right) break;
        const held = order[left]!;
        order[left] = order[right]!;
        order[right] = held;
        left += 1;
        right -= 1;
      }
      if (middle <= right) high = right;
      else if (middle >= left) low = left;
      else return;
    }
  }

  function build(from: number, to: number): void {
    if (to - from <= LEAF) return;
    let widest = 0;
    let extent = -1;
    for (let axis = 0; axis < 3; axis += 1) {
      let min = Infinity;
      let max = -Infinity;
      for (let slot = from; slot < to; slot += 1) {
        const value = key(slot, axis);
        if (value < min) min = value;
        if (value > max) max = value;
      }
      if (max - min > extent) {
        extent = max - min;
        widest = axis;
      }
    }
    const middle = (from + to) >> 1;
    select(from, to, middle, widest);
    axes[middle] = widest;
    build(from, middle);
    build(middle + 1, to);
  }
  build(0, order.length);

  return (x, y, z, count, limit = Infinity) => {
    const query = [x, y, z];
    // Squared distances while searching, nearest first.
    const found: { element: number; distance: number }[] = [];
    const reach = () => (found.length < count ? limit * limit : found[count - 1]!.distance);
    const consider = (slot: number) => {
      const element = order[slot]!;
      const distance = (key(slot, 0) - x) ** 2 + (key(slot, 1) - y) ** 2 + (key(slot, 2) - z) ** 2;
      if (distance > reach()) return;
      let at = found.length;
      while (at > 0 && (found[at - 1]!.distance > distance || (found[at - 1]!.distance === distance && found[at - 1]!.element > element))) at -= 1;
      found.splice(at, 0, { element, distance });
      if (found.length > count) found.pop();
    };
    const visit = (from: number, to: number): void => {
      if (to - from <= LEAF) {
        for (let slot = from; slot < to; slot += 1) consider(slot);
        return;
      }
      const middle = (from + to) >> 1;
      const axis = axes[middle]!;
      const side = query[axis]! - key(middle, axis);
      if (side <= 0) visit(from, middle);
      else visit(middle + 1, to);
      consider(middle);
      if (side * side > reach()) return;
      if (side <= 0) visit(middle + 1, to);
      else visit(from, middle);
    };
    if (count > 0) visit(0, order.length);
    return found.map(({ element, distance }) => ({ element, distance: Math.sqrt(distance) }));
  };
}
