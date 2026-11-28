// Band kernels for tests/kernel-pool.test.ts: plain JS, so a worker can import them.

/** Every byte says where it is: row, column, and the prop. Pure, so any split gives the same image. */
export function stamp({ props, width, y0, y1 }) {
  const data = new Uint8ClampedArray((y1 - y0) * width * 4);
  let out = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      data[out++] = (y * 7 + props.tag) & 255;
      data[out++] = (x * 3) & 255;
      data[out++] = (y + x) & 255;
      data[out++] = 255;
    }
  }
  return { data };
}

export function boom() {
  throw new Error('kernel exploded');
}

/** Ends the worker thread without a message. */
export function crash() {
  process.exit(3);
}
