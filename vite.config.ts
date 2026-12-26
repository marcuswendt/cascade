import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { vendorAssets } from './server/src/vendorAssets';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * The packages' public entries, pointed at their source. Most of Studio imports
 * that source by path; the package names lead to dist/, and with both in one
 * build every shared module ships twice.
 */
const packageSources = ['contracts', 'runtime'].flatMap((name) => {
  const directory = path.resolve(__dirname, 'packages', name);
  const { exports } = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')) as { exports: Record<string, { default: string }> };
  return Object.entries(exports).map(([entry, target]) => ({
    find: new RegExp(`^@cascade/${name}${entry.slice(1)}$`),
    replacement: path.join(directory, target.default.replace('./dist/', 'src/').replace(/\.js$/, '.ts')),
  }));
});

export default defineConfig({
  plugins: [
    svelte(),
    // /vendor/<name>/: the optional code editor and wasm-vips, found the way the Studio server finds them.
    {
      name: 'cascade-vendor-assets',
      configureServer(server) {
        server.middlewares.use(vendorAssets(() => ({ projectRoot: process.cwd(), installRoot: __dirname })));
      },
    },
  ],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      // Consumed as source: the canvas package is Svelte, compiled by this build.
      { find: '@cascade/canvas', replacement: path.resolve(__dirname, './packages/canvas/src') },
      ...packageSources,
    ]
  },
  optimizeDeps: {
    // manifold-3d finds its wasm beside itself, which a prebundled copy is not.
    exclude: ['svelte', 'manifold-3d']
  },
  // The loop worker loads node bodies on demand, which only a module worker can.
  worker: { format: 'es' },
  build: {
    // scripts/build.mjs points this at a staging directory and swaps it in on success.
    outDir: process.env.CASCADE_DIST_DIR ?? 'dist',
    target: 'esnext',
    sourcemap: false,
    chunkSizeWarningLimit: 1000
  }
});
