import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/ha-friendly-frigate-viewer_doorbell-card.ts',
      name: 'HaFriendlyFrigateViewerDoorbellCard',
      formats: ['es'],
      fileName: () => 'ha-friendly-frigate-viewer_doorbell-card.js',
    },
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
  },
});
