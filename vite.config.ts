import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const cardVersion = (process.env.CARD_VERSION || pkg.version).replace(/^v/, '');

function minifyLitCss(): Plugin {
  return {
    name: 'minify-lit-css',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('.ts') || id.includes('node_modules') || !code.includes('css`')) {
        return null;
      }
      const transformed = code.replace(/css`([^`]+)`/g, (full, body: string) => {
        if (body.includes('${')) return full;
        const minified = body
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/[\r\n\t]+/g, ' ')
          .replace(/ {2,}/g, ' ')
          .replace(/ *([{};,]) */g, '$1')
          .replace(/\( /g, '(')
          .replace(/ \)/g, ')')
          .replace(/;}/g, '}')
          .trim();
        return `css\`${minified}\``;
      });
      return transformed === code ? null : { code: transformed, map: null };
    },
  };
}

export default defineConfig({
  plugins: [minifyLitCss()],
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
