import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig(({ mode }) => {
  const legacy = mode === 'unsafe-eval';
  return {
    plugins: legacy ? [{
      name: 'monkeysjs-legacy-expressions',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === './expression.js' && importer === resolve(__dirname, 'src/dom/binding.js')) {
          return resolve(__dirname, 'src/dom/expression-unsafe.js');
        }
      }
    }] : [],
    build: {
      emptyOutDir: !legacy,
      lib: {
        entry: resolve(__dirname, 'src/index.js'),
        name: 'MonkeysJS',
        formats: ['es', 'umd', 'iife'],
        fileName: (format) => {
          const prefix = legacy ? 'monkeysjs.unsafe-eval' : 'monkeysjs';
          if (format === 'es') return legacy ? `${prefix}.mjs` : `${prefix}.esm.js`;
          if (format === 'umd') return `${prefix}.umd.js`;
          return `${prefix}.min.js`;
        }
      },
      rollupOptions: { output: { exports: 'named' } },
      minify: 'esbuild',
      sourcemap: true
    },
    define: {
      __VERSION__: JSON.stringify(process.env.npm_package_version || '1.0.0')
    },
    test: {
      globals: true,
      environment: 'jsdom'
    }
  };
});
