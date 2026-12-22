import test from 'node:test';
import assert from 'node:assert/strict';

import {
  colorForString,
  decodeEntities,
  escapeXml,
  estimateReadingTime,
  formatRelativeTime,
  formatShortDate,
  getInitial,
  makeArticleId,
  mapWithConcurrency,
  normalizeUrl,
  resolveUrl,
  stripHtml,
  truncate,
} from '../../src/core/utils.js';

test('normalizeUrl 补全协议、解析相对地址并规范化', () => {
  assert.equal(normalizeUrl('example.com/feed/'), 'https://example.com/feed');
  assert.equal(normalizeUrl('  https://example.com/feed/#top  '), 'https://example.com/feed');
  assert.equal(normalizeUrl('http://Example.com:80/'), 'http://example.com');
  assert.equal(normalizeUrl('/rss.xml', 'https://example.com/blog/'), 'https://example.com/rss.xml');
  assert.equal(normalizeUrl('feed.xml', 'https://example.com/blog/post'), 'https://example.com/blog/feed.xml');
  assert.equal(normalizeUrl('javascript:alert(1)'), '');
  assert.equal(normalizeUrl('ftp://example.com/feed'), '');
  assert.equal(normalizeUrl(''), '');
  assert.equal(normalizeUrl('not a url'), '');
});

test('resolveUrl 保留查询参数并解析相对路径', () => {
  assert.equal(resolveUrl('images/a.png', 'https://example.com/posts/1'), 'https://example.com/posts/images/a.png');
  assert.equal(resolveUrl('?page=2', 'https://example.com/posts/1'), 'https://example.com/posts/1?page=2');
  assert.equal(resolveUrl('//cdn.example.com/x.jpg', 'https://example.com/'), 'https://cdn.example.com/x.jpg');
});

test('makeArticleId 对同一 guid 稳定，对不同源或 guid 不同', () => {
  const a = makeArticleId('f_1', { guid: 'post-1', link: 'https://example.com/1', title: 'A' });
  const b = makeArticleId('f_1', { guid: 'post-1', link: 'https://example.com/1', title: 'A' });
  const c = makeArticleId('f_2', { guid: 'post-1' });
  const d = makeArticleId('f_1', { guid: 'post-2' });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
  assert.match(a, /^a_[a-z0-9]+$/);

  const byLink = makeArticleId('f_1', { link: 'https://example.com/no-guid' });
  const byLinkAgain = makeArticleId('f_1', { link: 'https://example.com/no-guid' });
  assert.equal(byLink, byLinkAgain);
});

test('stripHtml 与 decodeEntities 处理常见实体与标签', () => {
  assert.equal(stripHtml('<p>Hello&nbsp;<strong>world</strong></p><script>alert(1)</script>'), 'Hello world');
  assert.equal(decodeEntities('&lt;tag&gt; &amp; &#x4e2d;&#25991;'), '<tag> & 中文');
  assert.equal(stripHtml('<p>a</p><p>b</p>'), 'a\nb');
});

test('truncate 与 escapeXml', () => {
  assert.equal(truncate('abcdefgh', 5), 'abcd…');
  assert.equal(truncate('abc', 5), 'abc');
  assert.equal(escapeXml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&apos;&amp;');
});

test('estimateReadingTime 对中英文给出合理分钟数', () => {
  const chinese = '这是一段中文内容。'.repeat(100);
  assert.ok(estimateReadingTime(chinese) >= 2);
  assert.equal(estimateReadingTime('短'), 1);
  assert.ok(estimateReadingTime('word '.repeat(1000)) >= 4);
});

test('formatRelativeTime / formatShortDate 输出中文时间', () => {
  const now = new Date('2026-12-22T12:00:00+08:00').getTime();
  assert.equal(formatRelativeTime(now - 20 * 1000, now), '刚刚');
  assert.equal(formatRelativeTime(now - 12 * 60 * 1000, now), '12 分钟前');
  assert.equal(formatRelativeTime(now - 3 * 60 * 60 * 1000, now), '3 小时前');
  assert.equal(formatRelativeTime(now - 30 * 60 * 60 * 1000, now), '昨天');
  assert.equal(formatRelativeTime(now - 3 * 24 * 60 * 60 * 1000, now), '3 天前');
  assert.equal(formatShortDate(now, now), '12月22日');
  assert.equal(formatShortDate(new Date('2025-01-02T12:00:00+08:00').getTime(), now), '2025年1月2日');
  assert.equal(formatRelativeTime(0, now), '');
});

test('colorForString 稳定且返回调色板颜色', () => {
  assert.equal(colorForString('少数派'), colorForString('少数派'));
  assert.match(colorForString('少数派'), /^#[0-9a-f]{6}$/i);
  assert.equal(getInitial('少数派'), '少');
  assert.equal(getInitial('  hello'), 'H');
  assert.equal(getInitial(''), 'R');
});

test('mapWithConcurrency 限制并发并保持顺序', async () => {
  let active = 0;
  let maxActive = 0;
  const result = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (value) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return value * 2;
  });
  assert.deepEqual(result, [2, 4, 6, 8, 10]);
  assert.ok(maxActive <= 2);
});
