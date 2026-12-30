/**
 * `node --import` preload: stops the process at the rename that replaces a
 * `.cascade` file, the moment after the "did it change?" check, until a
 * `<PAUSE_AT>.go` file appears. It writes `<PAUSE_AT>` when it gets there.
 * Patched from outside so the save code itself has no test hook.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';

const marker = process.env.PAUSE_AT;
const cell = new Int32Array(new SharedArrayBuffer(4));
function pause(target) {
  if (!marker || !String(target).endsWith('.cascade')) return;
  fs.writeFileSync(marker, String(process.pid));
  while (!fs.existsSync(`${marker}.go`)) Atomics.wait(cell, 0, 0, 10);
}
const renameSync = fs.renameSync;
fs.renameSync = (from, to) => { pause(to); return renameSync(from, to); };
const rename = fsp.rename;
fsp.rename = async (from, to) => { pause(to); return rename(from, to); };
