import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';

await Promise.all(['monkeysjs', 'monkeysjs.unsafe-eval'].map(name => build({
  entryPoints: [name === 'monkeysjs' ? 'dist/monkeysjs.esm.js' : `dist/${name}.mjs`],
  outfile: `dist/${name}.cjs`,
  format: 'cjs',
  platform: 'browser',
  target: ['es2018'],
  bundle: false,
})));

await Promise.all([
  copyFile('dist/monkeysjs.esm.js', 'dist/monkeysjs.mjs'),
  build({
    entryPoints: ['src/live/index.js'],
    outfile: 'dist/monkeysjs.live.mjs',
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['es2018'],
    minify: true,
  }),
]);
