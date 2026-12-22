import test from 'node:test';
import assert from 'node:assert/strict';

import hljs from '../../vendor/highlight.js';

test('highlight.js 精简包已注册常用语言并支持别名', () => {
  for (const name of ['javascript', 'typescript', 'json', 'xml', 'css', 'bash', 'python', 'java', 'go', 'rust', 'sql', 'yaml', 'markdown']) {
    assert.ok(hljs.getLanguage(name), `应注册语言 ${name}`);
  }
  // 常见别名
  assert.equal(hljs.getLanguage('js')?.name, 'JavaScript');
  assert.equal(hljs.getLanguage('html')?.name, 'HTML, XML');
  assert.equal(hljs.getLanguage('sh')?.name, 'Bash');
  assert.equal(hljs.getLanguage('ts')?.name, 'TypeScript');
});

test('highlight 输出 hljs token 且正确转义 HTML', () => {
  const js = hljs.highlight('const reading = [{ day: "周一", minutes: 12 }];\n// 统计阅读量', {
    language: 'javascript',
  });
  assert.match(js.value, /class="hljs-keyword"/);
  assert.match(js.value, /class="hljs-string"/);
  assert.match(js.value, /class="hljs-number"/);
  assert.match(js.value, /class="hljs-comment"/);
  assert.match(js.value, /周一/);

  const html = hljs.highlight('<div class="card">Tom & Jerry</div>', { language: 'xml' });
  assert.match(html.value, /hljs-tag/);
  assert.match(html.value, /hljs-attr/);
  assert.match(html.value, /hljs-name/);
  assert.match(html.value, /&amp;/);
  assert.match(html.value, /&lt;/);
  assert.match(html.value, /Tom &amp; Jerry/);
  assert(!/<div class="card">/.test(html.value), '源码中的标签应被转义为 token 文本');
});

test('highlightAuto 能识别示例 JavaScript 与 Python 代码', () => {
  const js = hljs.highlightAuto(
    'function greet(name) {\n  const message = `Hello, ${name}`;\n  return message;\n}\nconsole.log(greet("world"));',
  );
  assert.equal(js.language, 'javascript');
  assert(js.relevance > 0);

  const py = hljs.highlightAuto('def add(a, b):\n    """Add two numbers."""\n    return a + b\n\nprint(add(1, 2))');
  assert.equal(py.language, 'python');
  assert(py.relevance > 0);
});

test('未知语言返回 undefined，便于调用方回退到纯文本', () => {
  assert.equal(hljs.getLanguage('not-a-real-language'), undefined);
});
