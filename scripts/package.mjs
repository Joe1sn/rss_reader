#!/usr/bin/env node
/**
 * 将可加载的扩展文件打包为 release/shiguang-rss-v<version>.zip。
 * 不包含测试、文档、node_modules 与源码里的 vendor 入口文件。
 */
import { readFile, readdir, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const releaseDir = path.join(root, 'release');
const outFile = path.join(releaseDir, `shiguang-rss-v${manifest.version}.zip`);

const INCLUDE_ROOT_FILES = ['manifest.json', 'reader.html', 'popup.html'];
const INCLUDE_DIRS = ['src', 'vendor', 'assets'];
const EXCLUDE = [
  /(^|\/)src\/vendor\//,
  /(^|\/)assets\/icons\/icon-1024\.png$/,
  /(^|\/)\.DS_Store$/,
  /(^|\/)Thumbs\.db$/,
];

async function collect(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collect(full, rel)));
    } else if (entry.isFile()) {
      files.push({ full, rel });
    }
  }
  return files;
}

const files = [];
for (const name of INCLUDE_ROOT_FILES) {
  files.push({ full: path.join(root, name), rel: name });
}
for (const dir of INCLUDE_DIRS) {
  const collected = await collect(path.join(root, dir), dir);
  files.push(...collected);
}

const zipEntries = {};
let totalBytes = 0;
for (const file of files) {
  if (EXCLUDE.some((pattern) => pattern.test(file.rel))) continue;
  const content = await readFile(file.full);
  zipEntries[file.rel] = new Uint8Array(content);
  totalBytes += content.length;
}

await mkdir(releaseDir, { recursive: true });
const zipped = zipSync(zipEntries, { level: 9 });
await writeFile(outFile, zipped);
const info = await stat(outFile);
console.log(`已打包 ${Object.keys(zipEntries).length} 个文件（原始 ${(totalBytes / 1024).toFixed(0)} KB）`);
console.log(`输出：${path.relative(root, outFile)}（${(info.size / 1024).toFixed(0)} KB）`);
console.log('解压后在 Chrome 扩展管理页选择“加载已解压的扩展程序”，指向解压目录即可。');
