import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { extractArticle } from '../../src/core/extract.js';

const ARTICLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>慢读：把注意力还给自己 | 拾光周刊</title>
  <meta property="og:title" content="慢读：把注意力还给自己">
  <meta property="og:site_name" content="拾光周刊">
  <meta name="author" content="林间">
  <link rel="canonical" href="https://example.com/articles/slow-reading">
</head>
<body>
  <header class="site-header"><nav><a href="/">首页</a><a href="/about">关于</a></nav></header>
  <main>
    <article class="post">
      <h1>慢读：把注意力还给自己</h1>
      <p class="byline">作者：林间</p>
      <p>我们每天被上万条信息擦肩而过，却很少真正停下来读完一段话。慢读不是拖延，而是把注意力重新放回自己手里。</p>
      <p>试着把手机放到另一个房间，给自己二十分钟。你会发现，文字原本是有呼吸的。</p>
      <p>这篇文章想聊聊三个小练习：<a href="/articles/slow-reading-2">留白</a>、<a href="https://example.com/notes">笔记</a>，以及每天清晨的十分钟。</p>
      <figure><img data-src="/media/inline-morning.svg" alt="清晨的远山"><figcaption>清晨的远山。</figcaption></figure>
      <h2>一、先把手机放到另一个房间</h2>
      <p>注意力像一束光，照到哪里，哪里才真正存在。把手机放到客厅充电，让书桌只留下书和一杯茶。</p>
      <p>你会经历几分钟的焦躁，然后一种久违的安静会慢慢浮上来。那不是无聊，而是大脑重新开始思考的迹象。</p>
      <blockquote>好的阅读，是让作者的想法在自己的脑海里住上一晚。</blockquote>
      <pre><code>const attention = focus("one thing");</code></pre>
      <script>window.__xss = 1;</script>
    </article>
  </main>
  <aside class="related"><h3>相关阅读</h3><ul><li><a href="/articles/other">另一篇文章</a></li></ul></aside>
  <footer><p>© 2026 拾光周刊</p></footer>
</body>
</html>`;

const URL = 'https://example.com/articles/slow-reading';

function makeDoc(html = ARTICLE_HTML, url = URL) {
  const dom = new JSDOM(html, { url });
  return { doc: dom.window.document, win: dom.window };
}

test('extractArticle 提取正文、标题、作者与站点信息，并净化/重写链接', () => {
  const { doc, win } = makeDoc();
  const result = extractArticle(ARTICLE_HTML, URL, { document: doc, window: win });
  assert.equal(result.ok, true, `应成功提取：${result.error || ''}`);
  assert.match(result.title, /慢读/);
  assert.equal(result.byline, '林间');
  assert.equal(result.siteName, '拾光周刊');
  assert.match(result.contentText, /我们每天被上万条信息擦肩而过/);
  assert.match(result.contentText, /把手机放到客厅充电/);
  assert.match(result.contentHtml, /<p>/);
  assert(result.length > 100, `正文长度应大于 100：${result.length}`);
  assert(result.readingTime >= 1);
  // 导航 / 页脚 / 相关阅读等噪声不应进入正文
  assert(!result.contentText.includes('© 2026 拾光周刊'), '页脚不应出现在正文');
  assert(!result.contentText.includes('相关阅读'), '侧栏不应出现在正文');
  // 脚本与内联事件被净化
  assert(!/<script/i.test(result.contentHtml), '不应保留 script');
  assert(!/onerror|onclick/i.test(result.contentHtml), '不应保留内联事件');
  // 相对链接与懒加载图片重写为绝对地址
  assert.match(result.contentHtml, /href="https:\/\/example\.com\/articles\/slow-reading-2"/);
  assert.match(result.contentHtml, /href="https:\/\/example\.com\/notes"/);
  assert.match(result.contentHtml, /src="https:\/\/example\.com\/media\/inline-morning\.svg"/);
  assert.match(result.contentHtml, /loading="lazy"/);
  assert.match(result.contentHtml, /referrerpolicy="no-referrer"/);
  assert.match(result.contentHtml, /target="_blank"/);
  assert.match(result.contentHtml, /rel="noopener noreferrer nofollow"/);
  // 标题、段落、引用与代码块保留
  assert.match(result.contentHtml, /<blockquote>/);
  assert.match(result.contentHtml, /<pre><code>/);
});

test('extractArticle 支持无 document 选项（Node 无 DOM 时返回失败而不抛异常）', () => {
  // Node 环境没有全局 DOMParser；不应抛出未捕获异常
  let result;
  assert.doesNotThrow(() => {
    result = extractArticle(ARTICLE_HTML, URL);
  });
  assert.equal(result.ok, false);
  assert.equal(result.contentHtml, '');
  assert(typeof result.error === 'string' && result.error.length > 0, '失败时应给出错误信息');
});

test('extractArticle 对空内容 / 非文章页面返回 ok:false 并保留标题', () => {
  const { doc, win } = makeDoc('<!doctype html><html><head><title>空白页</title></head><body><div>short</div></body></html>', 'https://example.com/blank');
  const result = extractArticle(doc.documentElement.outerHTML, 'https://example.com/blank', { document: doc, window: win });
  assert.equal(result.ok, false);
  assert.equal(result.title, '空白页');
  assert.equal(result.contentHtml, '');
  assert(typeof result.error === 'string' && result.error.length > 0);
});

test('extractArticle 拒绝 javascript: 链接与图片中的危险协议', () => {
  const html = `<!doctype html><html><head><title>危险链接测试</title></head><body><article>
    <h1>危险链接测试</h1>
    <p>这是一段足够长的正文，用来让 Readability 识别为文章主体。我们需要至少一百个字符的内容，才能通过最小长度检查，所以这里继续补充一些文字。</p>
    <p><a href="javascript:alert(1)">坏链接</a><a href="/safe">安全链接</a><img src="javascript:alert(2)" alt="坏图"><img src="/media/ok.svg" alt="好图"></p>
    <p>第二段正文继续补充内容，保证文章长度足够。阅读器应当只保留安全的链接与图片，并且不会把任何脚本带进页面里。</p>
  </article></body></html>`;
  const { doc, win } = makeDoc(html, 'https://example.com/safe');
  const result = extractArticle(html, 'https://example.com/safe', { document: doc, window: win });
  assert.equal(result.ok, true, result.error || '');
  assert(!/javascript:/i.test(result.contentHtml), '不应保留 javascript: 协议');
  assert.match(result.contentHtml, /href="https:\/\/example\.com\/safe"/);
  assert.match(result.contentHtml, /src="https:\/\/example\.com\/media\/ok\.svg"/);
});
