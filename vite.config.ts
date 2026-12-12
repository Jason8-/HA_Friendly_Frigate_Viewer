import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/frigate-doorbell-card.ts',
      name: 'FrigateDoorbellCard',
      formats: ['es'],
      fileName: () => 'frigate-doorbell-card.js',
    },
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
  },
});
