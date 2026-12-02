import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIST = resolve(process.env.CASCADE_DIST_DIR ?? 'dist');

for (const name of ['contracts', 'runtime', 'kit']) {
  const source = resolve('packages', name, 'dist');
  const destination = resolve(DIST, name);
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  cpSync(source, destination, { recursive: true });
}

// Published runtime files resolve contracts through the root package's actual
// self-reference, including when consumers install it under the `cascade`
// alias or link the workspace during project development.
// The kit (dist/kit) imports contracts the same way.
for (const file of [...filesUnder(resolve(DIST, 'runtime')), ...filesUnder(resolve(DIST, 'kit'))]) {
  if (!/\.(?:js|d\.ts|map)$/.test(file)) continue;
  const source = readFileSync(file, 'utf8');
  writeFileSync(
    file,
    source
      .replaceAll('@cascade/contracts', '@field/cascade/contracts')
      .replaceAll(/(from ')cascade\/contracts'/g, "$1@field/cascade/contracts'"),
  );
}

function filesUnder(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = resolve(directory, entry.name);
    return entry.isDirectory() ? filesUnder(file) : [file];
  });
}
