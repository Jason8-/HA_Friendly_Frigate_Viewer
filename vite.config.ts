import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const cardVersion = (process.env.CARD_VERSION || pkg.version).replace(/^v/, '');

export default defineConfig({
  define: {
    __CARD_VERSION__: JSON.stringify(cardVersion),
  },
  build: {
    rollupOptions: {
      input: 'src/ha-friendly-frigate-viewer_doorbell-card.ts',
      output: {
        format: 'es',
        entryFileNames: 'ha-friendly-frigate-viewer_doorbell-card.js',
        inlineDynamicImports: true,
      },
    },
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
  },
});
