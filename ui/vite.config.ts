import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// SvelteKit 3 no longer reads svelte.config.js: the former `kit.*` options are
// passed straight to the sveltekit() plugin. Non-kit options such as
// `preprocess` are forwarded to vite-plugin-svelte.
export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter({
        fallback: '404.html',
      }),
      paths: {
        relative: false,
      },
      prerender: {
        handleHttpError: 'warn',
        handleUnseenRoutes: 'ignore',
      },
      preprocess: vitePreprocess({ style: false }),
    }),
  ],
  base: '/',
  server: {
    port: 5173,
    host: true,
    allowedHosts: ['ui', 'localhost', '127.0.0.1', 'host.docker.internal'],
  },
});
