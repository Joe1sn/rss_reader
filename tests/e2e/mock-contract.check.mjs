/**
 * mock 内容 ↔ 应用解析契约自检（不需要 Chromium，`node tests/e2e/mock-contract.check.mjs`）。
 *
 * 在 E2E 启动浏览器之前，先用 Node + jsdom 验证：
 *   - mock 的 RSS / Atom / RDF / JSON Feed 能被 src/core/feed-parser.js 正确解析；
 *   - 首页 / 多候选页能被 discoverFeedsFromHtml 正确发现；
 *   - 短正文文章的全文页能被 fetchFullText 提取，懒加载图片 / 相对链接被重写；
 * 这样 mock 内容或解析器出问题时能快速定位，不必等浏览器。
 */
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { parseFeed, discoverFeedsFromHtml } from '../../src/core/feed-parser.js';
import { fetchFullText } from '../../src/core/fulltext.js';
import { sanitizeArticleHtml } from '../../src/core/sanitize.js';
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

const server = await startMockServer();
console.log(`mock server: ${server.url}`);
const EXPECT = [
  ['weekly', 6, 'application/rss+xml'],
  ['design', 5, 'application/atom+xml'],
  ['notes', 4, 'application/rdf+xml'],
  ['letters', 4, 'application/feed+json'],
  ['dynamic', 3, 'application/rss+xml'],
];
const parsedByKey = new Map();

try {
  for (const [key, count, contentType] of EXPECT) {
    await check(`parseFeed(${key})：标题/条数/链接/图片/日期/正文`, async () => {
      const url = server.feedUrl(key);
      const res = await fetch(url);
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('content-type').includes(contentType), `content-type=${res.headers.get('content-type')}`);
      const text = await res.text();
      const parsed = parseFeed(text, { url, contentType: res.headers.get('content-type') || '' });
      parsedByKey.set(key, parsed);
      assert.equal(parsed.feed.title, server.feedTitle(key), 'feed.title');
      assert.equal(parsed.items.length, count, 'items.length');
      assert.ok(parsed.feed.siteUrl.startsWith(server.url), `feed.siteUrl=${parsed.feed.siteUrl}`);
      assert.ok(parsed.feed.description && parsed.feed.description.length > 5, 'feed.description');
      for (const item of parsed.items) {
        assert.ok(item.title && item.title.length > 2, `item.title: ${JSON.stringify(item.title)}`);
        assert.ok(item.link.startsWith(`${server.url}/articles/`), `item.link 绝对地址：${item.link}`);
        assert.ok(item.image && item.image.startsWith(`${server.url}/media/`), `item.image 绝对地址（${item.title}）：${JSON.stringify(item.image)}`);
        assert.ok(Number.isFinite(item.publishedAt) && item.publishedAt > 0, `item.publishedAt：${item.title}`);
        assert.ok(item.contentHtml && item.contentHtml.length > 40, `item.contentHtml：${item.title}`);
        assert.ok(item.contentText && item.contentText.length > 20, `item.contentText：${item.title}`);
        assert.ok(item.author && item.author.length > 0, `item.author：${item.title}`);
        assert.ok(Array.isArray(item.categories) && item.categories.length > 0, `item.categories：${item.title}`);
      }
      const titles = parsed.items.map((i) => i.title);
      assert.equal(new Set(titles).size, titles.length, '标题不应重复');
    });
  }

  await check('短正文文章：contentText < 420（触发自动全文提取）', async () => {
    const weekly = parsedByKey.get('weekly');
    for (const part of ['把世界，收进一个安静的角落', '冬日散步']) {
      const item = weekly.items.find((i) => i.title.includes(part));
      assert.ok(item, `缺少文章：${part}`);
      assert.ok(item.contentText.length < 420, `《${part}》contentText 应 < 420，实际 ${item.contentText.length}`);
      assert.ok(!item.contentHtml.includes('全文提取验证句'), `《${part}》订阅源内容不应包含全文验证句`);
    }
  });

  await check('长正文文章：contentText ≥ 420（不触发自动全文提取）', async () => {
    const weekly = parsedByKey.get('weekly');
    for (const part of ['慢读：把注意力还给自己', '为思考而生的工具', '日常之物', '写给 2027 的一封信']) {
      const item = weekly.items.find((i) => i.title.includes(part));
      assert.ok(item, `缺少文章：${part}`);
      assert.ok(item.contentText.length >= 420, `《${part}》contentText 应 ≥ 420，实际 ${item.contentText.length}`);
    }
  });

  await check('JSON Feed 相对图片：订阅源保留相对地址，渲染净化时按文章链接重写为绝对地址', async () => {
    const letters = parsedByKey.get('letters');
    const item = letters.items.find((i) => i.title.includes('第二封：微小之物的清单'));
    assert.ok(item, '缺少《第二封：微小之物的清单》');
    assert.ok(item.contentHtml.includes('src="/media/inline-cup.svg"'), `订阅源内容应保留相对图片地址：${item.contentHtml.slice(0, 200)}`);
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${server.url}/` });
    const rendered = sanitizeArticleHtml(item.contentHtml, { baseUrl: item.link, window: dom.window });
    assert.ok(rendered.includes(`src="${server.url}/media/inline-cup.svg"`), `渲染净化后图片应重写为绝对地址：${rendered.slice(0, 300)}`);
    assert.ok(!/src="\/media\//.test(rendered), '渲染后不应残留相对图片地址');
  });

  await check('搜索关键词只出现在《为思考而生的工具》一篇', async () => {
    const hits = [];
    for (const parsed of parsedByKey.values()) {
      for (const item of parsed.items) {
        if (`${item.title} ${item.summary} ${item.contentText} ${item.author}`.includes(SEARCH_KEYWORD)) hits.push(item.title);
      }
    }
    assert.deepEqual(hits, ['为思考而生的工具：一份 2026 年的数字笔记清单']);
  });

  await check('首页发现：单候选 → 拾光周刊 RSS', async () => {
    const html = await (await fetch(`${server.url}/`)).text();
    const candidates = discoverFeedsFromHtml(html, `${server.url}/`);
    assert.equal(candidates.length, 1, `候选数：${JSON.stringify(candidates)}`);
    assert.equal(candidates[0].url, server.feedUrl('weekly'));
    assert.ok(/拾光周刊/.test(candidates[0].title || ''), `候选标题：${candidates[0].title}`);
  });

  await check('多候选页发现：2 个候选（设计札记 Atom / 阅读室 RDF）', async () => {
    const html = await (await fetch(`${server.url}/discover/`)).text();
    const candidates = discoverFeedsFromHtml(html, `${server.url}/discover/`);
    assert.equal(candidates.length, 2, `候选数：${JSON.stringify(candidates)}`);
    assert.ok(candidates.some((c) => c.url === server.feedUrl('design')), '缺少设计札记候选');
    assert.ok(candidates.some((c) => c.url === server.feedUrl('notes')), '缺少阅读室候选');
  });

  await check('全文提取：a-quiet-corner（懒加载图片/相对链接/长文）', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${server.url}/` });
    const result = await fetchFullText(`${server.url}/articles/a-quiet-corner`, { window: dom.window });
    assert.equal(result.ok, true);
    assert.ok(result.contentHtml.includes(FULLTEXT_MARKERS['a-quiet-corner']), '缺少全文验证句');
    assert.ok(result.contentText.includes(FULLTEXT_MARKERS['a-quiet-corner']), 'contentText 缺少全文验证句');
    assert.ok(result.length > 600, `提取正文过短：${result.length}`);
    assert.ok(result.title.includes('把世界，收进一个安静的角落'), `title=${result.title}`);

    const imgSrcs = [...result.contentHtml.matchAll(/<img[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(imgSrcs.length >= 2, `提取正文应含至少 2 张图片：${JSON.stringify(imgSrcs)}`);
    for (const src of imgSrcs) {
      assert.ok(src.startsWith(`${server.url}/media/`), `图片应重写为绝对地址：${src}`);
    }
    assert.ok(!/data-src=/.test(result.contentHtml), '提取结果不应残留 data-src');
    assert.ok(/<img[^>]*loading="lazy"/.test(result.contentHtml), '图片应带 loading=lazy');
    assert.ok(
      result.contentHtml.includes(`href="${server.url}/articles/slow-reading-in-a-fast-world"`),
      `相对链接应重写为绝对地址：${result.contentHtml.match(/<a [^>]*>/g)?.slice(0, 5).join(' ')}`
    );
    assert.ok(/target="_blank"/.test(result.contentHtml), '链接应 target=_blank');
    assert.ok(/rel="[^"]*noopener/.test(result.contentHtml), '链接 rel 应含 noopener');
    assert.ok(!/<script/i.test(result.contentHtml), '正文不应含 script');
    assert.ok(!/\son\w+=/i.test(result.contentHtml), '正文不应含内联事件');
    assert.ok(result.contentText.length > 500, `contentText 过短：${result.contentText.length}`);
  });

  await check('全文提取：winter-walk（懒加载图片/相对链接/长文）', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${server.url}/` });
    const result = await fetchFullText(`${server.url}/articles/winter-walk`, { window: dom.window });
    assert.equal(result.ok, true);
    assert.ok(result.contentHtml.includes(FULLTEXT_MARKERS['winter-walk']), '缺少全文验证句');
    const imgSrcs = [...result.contentHtml.matchAll(/<img[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(imgSrcs.length >= 2, `提取正文应含至少 2 张图片：${JSON.stringify(imgSrcs)}`);
    for (const src of imgSrcs) assert.ok(src.startsWith(`${server.url}/media/`), `图片绝对地址：${src}`);
    assert.ok(result.contentHtml.includes(`href="${server.url}/articles/design-of-everyday"`), '相对链接未重写');
  });

  await check('全文提取：tools-for-thinking（代码块保留）', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${server.url}/` });
    const result = await fetchFullText(`${server.url}/articles/tools-for-thinking`, { window: dom.window });
    assert.equal(result.ok, true);
    assert.ok(/<pre[\s>]/.test(result.contentHtml), '代码块 <pre> 应保留');
    assert.ok(result.contentHtml.includes('const reading'), '代码内容应保留');
    assert.ok(result.contentText.includes(SEARCH_KEYWORD), '正文应包含搜索关键词');
  });

  await check('文章页 404 / 非 HTML 全文提取失败路径', async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${server.url}/` });
    await assert.rejects(() => fetchFullText(`${server.url}/articles/not-exist`, { window: dom.window }), /获取全文失败|服务器返回/);
    await assert.rejects(() => fetchFullText(`${server.url}/feeds/weekly.xml`, { window: dom.window }), /不是 HTML|没有提取到/);
  });
} finally {
  await server.close();
}

const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} mock-contract checks passed`);
if (failed.length) {
  for (const f of failed) console.error(`FAILED: ${f.name}: ${f.error?.stack || f.error}`);
  process.exit(1);
}
