/**
 * mock 服务器自检（不需要 Chromium / 扩展，可直接 `node tests/e2e/mock-server.selfcheck.mjs`）。
 * 校验订阅源可访问、格式齐全、ETag/304 生效、动态新增文章、全文页与 OPML 夹具。
 */
import assert from 'node:assert/strict';
import { startMockServer } from './mock-server.mjs';
import { FULLTEXT_MARKERS, SEARCH_KEYWORD } from './mock-content.mjs';

const checks = [];
async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (error) {
    checks.push({ name, ok: false, error });
    console.error(`  FAIL  ${name}\n        ${error.message}`);
  }
}

const server = await startMockServer({ port: 0 });
console.log(`mock server: ${server.url}`);

const FEEDS = [
  ['weekly', '/feeds/weekly.xml', 'application/rss+xml', '拾光周刊', 6],
  ['design', '/feeds/design.atom', 'application/atom+xml', '设计札记', 5],
  ['notes', '/feeds/notes.rdf', 'application/rdf+xml', '阅读室', 4],
  ['letters', '/feeds/letters.json', 'application/feed+json', '晨间来信', 4],
  ['dynamic', '/feeds/dynamic.xml', 'application/rss+xml', '拾光实验室', 3],
];

try {
  for (const [key, path, contentType, title, count] of FEEDS) {
    await check(`feed ${key} (${path})`, async () => {
      const res = await fetch(server.url + path);
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('content-type').includes(contentType), `content-type=${res.headers.get('content-type')}`);
      assert.ok(res.headers.get('etag'), 'missing ETag');
      const text = await res.text();
      assert.ok(text.includes(title), 'missing title');
      if (key !== 'dynamic') {
        assert.equal((text.match(/<item[\s>]/g) || []).length || (text.match(/<entry[\s>]/g) || []).length || (text.match(/"id": "shiguang-/g) || []).length, count, 'unexpected item count');
      }
      assert.ok(text.includes(SEARCH_KEYWORD) || key !== 'weekly', 'weekly should contain search keyword');
      if (key === 'letters') {
        assert.ok(text.includes('\\"/media/inline-cup.svg\\"'), 'relative image expected in JSON feed content_html');
        assert.ok(text.includes('"image": "' + server.url + '/media/inline-cup.svg"'), 'absolute image field expected');
      }
    });
  }

  await check('homepage has exactly one RSS alternate', async () => {
    const html = await (await fetch(server.url + '/')).text();
    const links = [...html.matchAll(/<link[^>]+rel="alternate"[^>]*>/g)].map((m) => m[0]);
    assert.equal(links.length, 1);
    assert.ok(links[0].includes('/feeds/weekly.xml'));
  });

  await check('discover page has two alternates', async () => {
    const html = await (await fetch(server.url + '/discover/')).text();
    const links = [...html.matchAll(/<link[^>]+rel="alternate"[^>]*>/g)].map((m) => m[0]);
    assert.equal(links.length, 2);
    assert.ok(links.some((l) => l.includes('/feeds/design.atom')));
    assert.ok(links.some((l) => l.includes('/feeds/notes.rdf')));
  });

  await check('ETag / If-None-Match returns 304', async () => {
    const first = await fetch(server.url + '/feeds/weekly.xml');
    const etag = first.headers.get('etag');
    await first.text();
    const second = await fetch(server.url + '/feeds/weekly.xml', { headers: { 'If-None-Match': etag } });
    assert.equal(second.status, 304);
    assert.equal(await second.text(), '');
    assert.equal(server.feedStats('weekly').notModified, 1);
    assert.equal(server.feedStats('weekly').lastIfNoneMatch, etag);
  });

  await check('If-Modified-Since returns 304', async () => {
    const first = await fetch(server.url + '/feeds/design.atom');
    const lastModified = first.headers.get('last-modified');
    await first.text();
    const second = await fetch(server.url + '/feeds/design.atom', { headers: { 'If-Modified-Since': lastModified } });
    assert.equal(second.status, 304);
  });

  await check('dynamic addArticle changes ETag and item count', async () => {
    const before = await fetch(server.url + '/feeds/dynamic.xml');
    const etagBefore = before.headers.get('etag');
    const beforeText = await before.text();
    assert.equal((beforeText.match(/<item>/g) || []).length, 3);

    const article = server.addArticle('dynamic');
    assert.equal(article.slug, 'lab-new-snow');
    assert.ok(article.title.includes('雪'));

    const after = await fetch(server.url + '/feeds/dynamic.xml');
    const etagAfter = after.headers.get('etag');
    const afterText = await after.text();
    assert.notEqual(etagBefore, etagAfter, 'ETag should change after adding an article');
    assert.equal((afterText.match(/<item>/g) || []).length, 4);
    assert.ok(afterText.includes('一场雪之后的清晨'));

    const stale = await fetch(server.url + '/feeds/dynamic.xml', { headers: { 'If-None-Match': etagBefore } });
    assert.equal(stale.status, 200, 'stale ETag must get 200');
    await stale.text();
  });

  await check('POST /api/articles adds an article', async () => {
    const res = await fetch(server.url + '/api/articles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feed: 'dynamic', slug: 'api-article', title: '接口新增：测试文章', summary: '通过 HTTP 接口新增。' }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.article.slug, 'api-article');
    const feed = await (await fetch(server.url + '/feeds/dynamic.xml')).text();
    assert.ok(feed.includes('接口新增：测试文章'));
    assert.equal((feed.match(/<item>/g) || []).length, 5);
  });

  await check('article page has lazy image, relative link, marker and code block', async () => {
    const html = await (await fetch(server.url + '/articles/a-quiet-corner')).text();
    assert.ok(html.includes(FULLTEXT_MARKERS['a-quiet-corner']), 'marker missing');
    assert.ok(html.includes('data-src="/media/'), 'lazy image missing');
    assert.ok(html.includes('href="/articles/slow-reading-in-a-fast-world"'), 'relative link missing');
    const contentHtml = html.slice(html.indexOf('class="post-content'));
    assert.ok(!/(?<!data-)src="\/media\//.test(contentHtml), 'article body images should be lazy (data-src), not eager src');
    assert.ok(contentHtml.includes('data-src="/media/inline-morning.svg"'), 'inline lazy image missing');
    assert.ok(contentHtml.includes('data-src="/media/inline-books.svg"'), 'second inline lazy image missing');
    assert.ok(html.includes('<article'), 'article element missing');
    assert.ok(html.length > 6000, `page too short: ${html.length}`);

    const tools = await (await fetch(server.url + '/articles/tools-for-thinking')).text();
    assert.ok(tools.includes('<pre><code>'), 'code block missing');
    assert.ok(tools.includes('Rust'), 'search keyword missing');
  });

  await check('feed content for short articles does not leak fulltext marker', async () => {
    const feed = await (await fetch(server.url + '/feeds/weekly.xml')).text();
    assert.ok(!feed.includes(FULLTEXT_MARKERS['a-quiet-corner']), 'marker leaked into feed');
    assert.ok(!feed.includes(FULLTEXT_MARKERS['winter-walk']), 'marker leaked into feed');
  });

  await check('media SVG and logos are served', async () => {
    for (const name of ['inline-reading', 'inline-morning', 'cover-weekly', 'logo-weekly', 'logo-lab']) {
      const res = await fetch(`${server.url}/media/${name}.svg`);
      assert.equal(res.status, 200, name);
      assert.ok((res.headers.get('content-type') || '').includes('image/svg+xml'));
      const text = await res.text();
      assert.ok(text.startsWith('<svg'), name);
    }
    assert.equal((await fetch(`${server.url}/media/nope.svg`)).status, 404);
  });

  await check('OPML fixture has 3 feeds / 2 folders', async () => {
    const res = await fetch(server.importOpmlUrl());
    assert.equal(res.status, 200);
    const xml = await res.text();
    assert.ok(xml.includes('xmlUrl="' + server.feedUrl('notes') + '"'));
    assert.ok(xml.includes('xmlUrl="' + server.feedUrl('letters') + '"'));
    assert.ok(xml.includes('xmlUrl="' + server.url + '/feeds/missing.xml"'));
    assert.ok(xml.includes('text="阅读"'));
    assert.equal((xml.match(/xmlUrl=/g) || []).length, 3);
  });

  await check('missing feed / broken feed / favicon', async () => {
    assert.equal((await fetch(server.url + '/feeds/missing.xml')).status, 404);
    const broken = await fetch(server.url + '/feeds/broken.xml');
    assert.equal(broken.status, 200);
    assert.ok((await broken.text()).includes('不是'));
    assert.equal((await fetch(server.url + '/favicon.ico')).status, 204);
    assert.equal((await fetch(server.url + '/nope')).status, 404);
  });

  await check('server.reset() restores initial state', async () => {
    server.reset();
    const feed = await (await fetch(server.url + '/feeds/dynamic.xml')).text();
    assert.equal((feed.match(/<item>/g) || []).length, 3);
    assert.equal(server.stats.totalRequests, 1, 'reset should clear stats before the fetch');
  });
} finally {
  await server.close();
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} mock-server checks passed`);
if (failed.length) {
  for (const f of failed) console.error(`FAILED: ${f.name}: ${f.error?.stack || f.error}`);
  process.exit(1);
}
