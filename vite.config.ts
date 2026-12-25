import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'path';
import { fileURLToPath } from 'url';
import { vendorAssets } from './server/src/vendorAssets';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
    alias: {
      '@': path.resolve(__dirname, './src'),
      // Consumed as source: the canvas package is Svelte, compiled by this build.
      '@cascade/canvas': path.resolve(__dirname, './packages/canvas/src')
    }
  },
  optimizeDeps: {
    // manifold-3d finds its wasm beside itself, which a prebundled copy is not.
    exclude: ['svelte', 'manifold-3d']
  },
  build: {
    // scripts/build.mjs points this at a staging directory and swaps it in on success.
    outDir: process.env.CASCADE_DIST_DIR ?? 'dist',
    target: 'esnext',
    sourcemap: false,
    chunkSizeWarningLimit: 1000
  }
});
