import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { FullTextError, fetchFullText } from '../../src/core/fulltext.js';

const ARTICLE_URL = 'https://example.com/articles/slow-reading';
const ARTICLE_HTML = `<!doctype html>
<html lang="zh-CN"><head>
  <title>慢读：把注意力还给自己 | 拾光周刊</title>
  <meta property="og:title" content="慢读：把注意力还给自己">
  <meta property="og:site_name" content="拾光周刊">
  <meta name="author" content="林间">
</head><body>
  <nav><a href="/">首页</a></nav>
  <article>
    <h1>慢读：把注意力还给自己</h1>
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
  <footer>© 2026 拾光周刊</footer>
</body></html>`;

function makeDoc(html = ARTICLE_HTML, url = ARTICLE_URL) {
  const dom = new JSDOM(html, { url });
  return { document: dom.window.document, window: dom.window };
}

function htmlResponse(html = ARTICLE_HTML, { status = 200, contentType = 'text/html; charset=utf-8', headers = {} } = {}) {
  return new Response(status === 204 ? null : html, {
    status,
    headers: { 'Content-Type': contentType, ...headers },
  });
}

test('fetchFullText 抓取文章页并返回净化后的全文与元信息', async () => {
  let calledUrl = '';
  let calledOptions = null;
  const result = await fetchFullText(ARTICLE_URL, {
    ...makeDoc(),
    fetchImpl: async (url, options) => {
      calledUrl = url;
      calledOptions = options;
      return htmlResponse();
    },
  });

  assert.equal(calledUrl, ARTICLE_URL);
  assert.equal(calledOptions.method, 'GET');
  assert.match(calledOptions.headers.Accept, /text\/html/);
  assert.equal(result.ok, true);
  assert.match(result.title, /慢读/);
  assert.equal(result.byline, '林间');
  assert.equal(result.siteName, '拾光周刊');
  assert.equal(result.url, ARTICLE_URL);
  assert(Number.isFinite(result.fetchedAt) && result.fetchedAt > 0);
  assert(result.readingTime >= 1);
  assert.match(result.contentText, /我们每天被上万条信息擦肩而过/);
  assert.match(result.contentHtml, /href="https:\/\/example\.com\/articles\/slow-reading-2"/);
  assert.match(result.contentHtml, /src="https:\/\/example\.com\/media\/inline-morning\.svg"/);
  assert.match(result.contentHtml, /loading="lazy"/);
  assert.match(result.contentHtml, /target="_blank"/);
  assert(!/<script/i.test(result.contentHtml), '全文中的脚本应被净化');
  assert(!/javascript:/i.test(result.contentHtml));
  assert(!result.contentText.includes('© 2026 拾光周刊'), '页脚不应进入正文');
});

test('fetchFullText 对非 http(s) 链接抛出 INVALID_URL', async () => {
  await assert.rejects(
    () => fetchFullText('javascript:alert(1)', { fetchImpl: async () => htmlResponse() }),
    (error) => error instanceof FullTextError && error.code === 'INVALID_URL',
  );
  await assert.rejects(
    () => fetchFullText('', { fetchImpl: async () => htmlResponse() }),
    (error) => error instanceof FullTextError && error.code === 'INVALID_URL',
  );
  await assert.rejects(
    () => fetchFullText('file:///C:/secret.html', { fetchImpl: async () => htmlResponse() }),
    (error) => error instanceof FullTextError && error.code === 'INVALID_URL',
  );
});

test('fetchFullText 对 HTTP 错误、非 HTML 与超大响应给出中文错误', async () => {
  await assert.rejects(
    () => fetchFullText(ARTICLE_URL, { fetchImpl: async () => htmlResponse('server error', { status: 500, contentType: 'text/plain' }) }),
    (error) => error instanceof FullTextError && error.code === 'HTTP_ERROR' && /500/.test(error.message),
  );
  await assert.rejects(
    () => fetchFullText(ARTICLE_URL, { fetchImpl: async () => htmlResponse('{}', { contentType: 'application/json' }) }),
    (error) => error instanceof FullTextError && error.code === 'NOT_HTML' && /不是 HTML/.test(error.message),
  );
  await assert.rejects(
    () => fetchFullText(ARTICLE_URL, {
      fetchImpl: async () => htmlResponse('<html><body>big</body></html>', { headers: { 'Content-Length': String(6 * 1024 * 1024) } }),
    }),
    (error) => error instanceof FullTextError && error.code === 'TOO_LARGE' && /过大/.test(error.message),
  );
});

test('fetchFullText 网络异常与超时转换为 FullTextError', async () => {
  await assert.rejects(
    () => fetchFullText(ARTICLE_URL, { fetchImpl: async () => { throw new Error('ECONNRESET'); } }),
    (error) => error instanceof FullTextError && error.code === 'NETWORK_ERROR' && /网络请求出错/.test(error.message),
  );
  await assert.rejects(
    () => fetchFullText(ARTICLE_URL, {
      fetchImpl: () => new Promise(() => {}),
      timeoutMs: 40,
    }),
    (error) => error instanceof FullTextError && error.code === 'TIMEOUT' && /超时/.test(error.message),
  );
});

test('fetchFullText 提取不到正文时抛出 EXTRACT_FAILED', async () => {
  const blank = '<!doctype html><html><head><title>空页面</title></head><body><p>短</p></body></html>';
  await assert.rejects(
    () => fetchFullText('https://example.com/blank', {
      ...makeDoc(blank, 'https://example.com/blank'),
      fetchImpl: async () => htmlResponse(blank),
    }),
    (error) => error instanceof FullTextError && error.code === 'EXTRACT_FAILED' && /没有提取到可读的正文/.test(error.message),
  );
});

test('fetchFullText 仅在缺少 Content-Type 时根据正文判断 HTML，并拒绝非 HTML 文本', async () => {
  const ok = await fetchFullText(ARTICLE_URL, {
    ...makeDoc(),
    fetchImpl: async () => htmlResponse(ARTICLE_HTML, { contentType: '' }),
  });
  assert.equal(ok.ok, true);

  await assert.rejects(
    () => fetchFullText(ARTICLE_URL, {
      fetchImpl: async () => htmlResponse('plain text, not a page', { contentType: '' }),
    }),
    (error) => error instanceof FullTextError && error.code === 'NOT_HTML',
  );
});
