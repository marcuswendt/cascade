/** Three-component arithmetic shared by the 3D operations. */

/** `columns` times `value`: each column is where one input axis goes. */
export function combine(
  columns: readonly (readonly number[])[],
  value: readonly number[],
): number[] {
  const [x = 0, y = 0, z = 0] = value;
  return [0, 1, 2].map(
    (axis) => columns[0]![axis]! * x + columns[1]![axis]! * y + columns[2]![axis]! * z,
  );
}

export const cross = (a: readonly number[], b: readonly number[]): number[] => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];

/** Unit length, or undefined for a direction a zero scale has flattened. */
export function unit(a: readonly number[]): number[] | undefined {
  const length = Math.hypot(...a);
  return length > 0 ? a.map((component) => component / length) : undefined;
}
