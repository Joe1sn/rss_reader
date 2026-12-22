#!/usr/bin/env node
/**
 * 将第三方依赖打包为可直接在 Chrome 扩展中加载的 ESM 文件，输出到 vendor/。
 * 运行：npm run vendor
 */
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'vendor');
await mkdir(outdir, { recursive: true });

const entries = {
  readability: 'src/vendor/readability-entry.js',
  purify: 'src/vendor/purify-entry.js',
  'fast-xml-parser': 'src/vendor/fast-xml-parser-entry.js',
  highlight: 'src/vendor/highlight-entry.js',
};

await build({
  absWorkingDir: root,
  entryPoints: entries,
  outdir,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome116'],
  mainFields: ['module', 'main'],
  minify: false,
  legalComments: 'inline',
  logLevel: 'info',
});

console.log('\nVendor bundles written to vendor/:');
for (const name of Object.keys(entries)) console.log(`  - vendor/${name}.js`);
