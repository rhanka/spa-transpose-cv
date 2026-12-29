import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

// Served under /next/ beside the current Svelte UI until the pages are ported.
export default defineConfig({
  plugins: [preact()],
  base: '/next/',
  // Do not inherit ui/postcss.config.cjs (Tailwind): this app has no CSS of its own.
  css: { postcss: { plugins: [] } },
  build: {
    outDir: 'build',
    emptyOutDir: true,
  },
  server: {
    port: 5174,
    host: true,
  },
});
