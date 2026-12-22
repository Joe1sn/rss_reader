import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { sanitizeArticleHtml } from '../../src/core/sanitize.js';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.com/' });
const win = dom.window;
const BASE = 'https://example.com/posts/2026/hello';

function sanitize(html, options = {}) {
  return sanitizeArticleHtml(html, { baseUrl: BASE, window: win, ...options });
}

test('净化危险标签、事件处理器与 javascript: 链接', () => {
  const html = `
    <p onclick="alert(1)" style="color:red" id="x" class="y">正文 <strong>加粗</strong></p>
    <script>window.__xss = 1</script>
    <style>body{display:none}</style>
    <iframe src="https://evil.example"></iframe>
    <object data="x"></object><embed src="x">
    <form action="/steal"><input name="q"><button>提交</button></form>
    <a href="javascript:alert(1)">危险链接</a>
    <a href="  java&#x09;script:alert(2)">混淆链接</a>
    <img src="x" onerror="alert(3)" style="width:999px">
    <svg onload="alert(4)"><circle r="10"/></svg>
  `;
  const out = sanitize(html);
  assert(!/<script/i.test(out), '不应保留 script');
  assert(!/<style/i.test(out), '不应保留 style');
  assert(!/<iframe/i.test(out), '不应保留 iframe');
  assert(!/<object/i.test(out), '不应保留 object');
  assert(!/<embed/i.test(out), '不应保留 embed');
  assert(!/<form/i.test(out), '不应保留 form');
  assert(!/<input/i.test(out), '不应保留 input');
  assert(!/<button/i.test(out), '不应保留 button');
  assert(!/<svg/i.test(out), '不应保留 svg');
  assert(!/onclick|onerror|onload/i.test(out), '不应保留内联事件');
  assert(!/javascript:/i.test(out), '不应保留 javascript: 协议');
  assert(!/style=|id="x"|class="y"/i.test(out), '不应保留 style/id/class');
  assert.match(out, /正文/);
  assert.match(out, /<strong>加粗<\/strong>/);
  assert(!/alert\(/.test(out.replace(/<[^>]+>/g, '')), '不应执行或保留脚本内容');
});

test('重写相对链接与图片，添加 target/rel 与懒加载安全属性', () => {
  const out = sanitize(`
    <p><a href="/posts/other">站内链接</a> <a href="next.html">相对链接</a> <a href="mailto:hi@example.com">邮件</a></p>
    <p><img src="images/a.png" alt="图 A" width="640" height="360"></p>
    <p><img data-src="/media/lazy.jpg" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="懒加载"></p>
    <p><img data-original="//cdn.example.com/b.png" alt="协议相对"></p>
  `);
  assert.match(out, /href="https:\/\/example\.com\/posts\/other"/);
  assert.match(out, /href="https:\/\/example\.com\/posts\/2026\/next\.html"/);
  assert.match(out, /href="mailto:hi@example\.com"/);
  const links = [...out.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(links.length, 3);
  for (const tag of links) {
    assert.match(tag, /target="_blank"/, '链接应新窗口打开');
    assert.match(tag, /rel="noopener noreferrer nofollow"/, '链接应带安全 rel');
  }
  assert.match(out, /src="https:\/\/example\.com\/posts\/2026\/images\/a\.png"/);
  assert.match(out, /src="https:\/\/example\.com\/media\/lazy\.jpg"/);
  assert.match(out, /src="https:\/\/cdn\.example\.com\/b\.png"/);
  assert(!/data-src|data-original/i.test(out), '懒加载属性应被移除');
  assert(!/R0lGODlhAQABAIAAAAAAAP/.test(out), '占位 1x1 gif 应被替换');
  const imgs = [...out.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(imgs.length, 3);
  for (const tag of imgs) {
    assert.match(tag, /loading="lazy"/);
    assert.match(tag, /decoding="async"/);
    assert.match(tag, /referrerpolicy="no-referrer"/);
  }
  assert.match(out, /alt="图 A"/);
});

test('移除 1x1 跟踪像素与空链接，保留安全结构', () => {
  const out = sanitize(`
    <p><img src="https://tracker.example/pixel.gif" width="1" height="1" alt=""></p>
    <p><img src="/images/real.jpg" width="640" height="360" alt="真图"></p>
    <p><a href="javascript:void(0)">空链接</a><a href="">空</a></p>
    <blockquote cite="https://example.com/src">引用</blockquote>
    <pre><code>const a = 1 &lt; 2;</code></pre>
    <table><thead><tr><th colspan="2">表头</th></tr></thead><tbody><tr><td>甲</td><td>乙</td></tr></tbody></table>
    <h2>小标题</h2><ul><li>一</li><li>二</li></ul>
  `);
  assert(!out.includes('pixel.gif'), '跟踪像素应被移除');
  assert(out.includes('real.jpg'), '正常尺寸的图片应保留');
  assert(!/<a\b[^>]*href="javascript:/i.test(out), '危险链接应被移除 href');
  assert(!/<a\b[^>]*href=""/i.test(out), '空 href 应被移除');
  assert.match(out, /<blockquote[^>]*cite="https:\/\/example\.com\/src"[^>]*>引用<\/blockquote>/);
  assert.match(out, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(out, /<table>/);
  assert.match(out, /colspan="2"/);
  assert.match(out, /<h2>小标题<\/h2>/);
  assert.match(out, /<ul><li>一<\/li><li>二<\/li><\/ul>/);
});

test('处理无 baseUrl、空输入与 data:image 白名单', () => {
  assert.equal(sanitize('', { baseUrl: '' }).trim(), '');
  const noBase = sanitizeArticleHtml('<p><a href="/local">本地</a><img src="/img.png" alt="x"><a href="javascript:alert(1)">坏</a></p>', { window: win });
  // 契约允许无 baseUrl 时保留相对地址（或移除）；但必须仍然移除危险协议并补齐安全属性
  assert(!/javascript:/i.test(noBase), '无 baseUrl 时仍必须移除 javascript: 链接');
  if (/<a\b[^>]*href=/.test(noBase)) {
    assert.match(noBase, /href="\/local"/, '相对链接保持相对地址');
    assert.match(noBase, /target="_blank"/, '相对链接仍应带 target');
  }
  if (/<img\b/.test(noBase)) {
    assert.match(noBase, /src="\/img\.png"/, '相对图片保持相对地址');
    assert.match(noBase, /loading="lazy"/, '相对图片仍应带懒加载属性');
  }
  const dataImg = sanitize('<p><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==" alt="内嵌"></p>');
  assert.match(dataImg, /src="data:image\/png;base64,/);
  const svgData = sanitize('<p><img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+" alt="svg"></p>');
  assert(!/data:image\/svg/i.test(svgData), 'data:image/svg+xml 应被拒绝');
});

test('代码块仅保留语言提示类名，供语法高亮使用', () => {
  const out = sanitize(`
    <pre class="language-js evil-class"><code class="language-javascript hljs" onclick="alert(1)">const x = 1;</code></pre>
    <pre class="lang-python"><code class="lang-py">print("hi")</code></pre>
    <code class="lang-c++">int main() {}</code>
    <p class="note" id="p1">普通段落</p>
    <div class="language-js">不是代码块</div>
  `);
  assert.match(out, /<pre class="language-js">/);
  assert.match(out, /<code class="language-javascript">/);
  assert.match(out, /<pre class="lang-python">/);
  assert.match(out, /<code class="lang-py">/);
  assert.match(out, /<code class="lang-c\+\+">/);
  assert(!/evil-class|hljs|onclick/i.test(out), '非语言提示的 class 与事件属性应被剥离');
  assert(!/<p\s[^>]*class=/.test(out), '普通段落不应保留 class');
  assert(!/<div[^>]*class=/.test(out), 'div 不应保留 class');
  assert.match(out, /<div>不是代码块<\/div>/);
});

test('净化结果可安全地重复净化（幂等）', () => {
  const first = sanitize('<p><a href="/a">A</a><img data-src="/b.png" alt="B"></p><script>x</script>');
  const second = sanitize(first);
  assert.equal(second, first);
});
