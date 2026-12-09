import tailwindcss from '@tailwindcss/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig(({ mode }) => {
  const standalone = mode === 'standalone';
  return {
    base: './',
    plugins: [tailwindcss(), svelte(), ...(standalone ? [viteSingleFile()] : [])],
    worker: { format: 'iife' },
    build: {
      outDir: standalone ? 'dist-standalone' : 'dist-pages',
      emptyOutDir: true,
      target: 'es2022',
      assetsInlineLimit: standalone ? 100_000_000 : 4096,
      chunkSizeWarningLimit: 1600,
      rollupOptions: standalone ? { output: { inlineDynamicImports: true } } : undefined,
    },
  };
});
