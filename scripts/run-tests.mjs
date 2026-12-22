#!/usr/bin/env node
/**
 * 在当前进程内依次加载 tests/unit 下的测试文件。
 * 这样在 Windows 沙箱（禁止 node:test 子进程 spawn）中也能运行；
 * 每个测试文件仍使用 node:test 的 test()/beforeEach()/after()。
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unitDir = path.join(root, 'tests', 'unit');
const files = (await readdir(unitDir)).filter((name) => name.endsWith('.test.js')).sort();

if (!files.length) {
  console.error('没有找到单元测试文件');
  process.exit(1);
}

console.log(`运行 ${files.length} 个单元测试文件：${files.join(', ')}\n`);
for (const file of files) {
  await import(pathToFileURL(path.join(unitDir, file)).href);
}
