import { build } from "esbuild";

await Promise.all(['monkeysjs', 'monkeysjs.unsafe-eval'].map(name => build({
  entryPoints: [name === 'monkeysjs' ? 'dist/monkeysjs.esm.js' : `dist/${name}.mjs`],
  outfile: `dist/${name}.cjs`,
  format: 'cjs',
  platform: 'browser',
  target: ['es2018'],
  bundle: false,
})));
