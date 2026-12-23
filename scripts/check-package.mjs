import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tarball = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), 'monkeysjs-pack-'));
try {
  writeFileSync(join(cwd, 'package.json'), '{"private":true}');
  execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', tarball], { cwd });
  const root = join(cwd, 'node_modules/monkeysjs');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const file of ['monkeysjs.mjs', 'monkeysjs.cjs', 'monkeysjs.min.js', 'monkeysjs.umd.js', 'monkeysjs.live.mjs']) {
    assert.doesNotMatch(readFileSync(join(root, 'dist', file), 'utf8'), /\b(?:Function|eval)\s*\(/);
  }
  for (const entry of Object.values(manifest.exports)) {
    if (entry.types) readFileSync(join(root, entry.types));
  }
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import pkg, { createApp } from 'monkeysjs';
    import { createApp as legacy } from 'monkeysjs/unsafe-eval';
    import { MLLive } from 'monkeysjs/live';
    const require = createRequire(import.meta.url);
    assert.equal(pkg.version, ${JSON.stringify(manifest.version)});
    for (const factory of [createApp, legacy, require('monkeysjs').createApp, require('monkeysjs/unsafe-eval').createApp]) {
      assert.equal(typeof factory, 'function');
    }
    assert.equal(typeof MLLive.boot, 'function');
  `], { cwd });
  console.log('Clean tarball install and entry point checks passed.');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
