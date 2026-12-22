import test from 'node:test';
import assert from 'node:assert/strict';

import { OpmlParseError, buildOpml, parseOpml } from '../../src/core/opml.js';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>我的订阅</title></head>
  <body>
    <outline text="科技" title="科技">
      <outline type="rss" text="少数派" title="少数派" xmlUrl="https://sspai.com/feed" htmlUrl="https://sspai.com/"/>
      <outline type="rss" text="重复项" title="重复项" xmlUrl="https://sspai.com/feed/"/>
    </outline>
    <outline text="阅读" title="阅读">
      <outline text="子分组">
        <outline type="rss" text="阮一峰" xmlUrl="https://www.ruanyifeng.com/blog/atom.xml" htmlUrl="https://www.ruanyifeng.com/blog/"/>
      </outline>
      <outline text="空分组" title="空分组"/>
    </outline>
    <outline type="rss" text="未分组源" title="未分组源" xmlUrl="https://example.com/rss.xml"/>
    <outline type="rss" text="无效源" title="无效源" xmlUrl="javascript:alert(1)"/>
    <outline type="rss" text="空地址" title="空地址" xmlUrl=""/>
  </body>
</opml>`;

test('parseOpml 解析分组、嵌套与未分组订阅，跳过无效地址', () => {
  const result = parseOpml(SAMPLE);
  assert.equal(result.title, '我的订阅');
  assert.equal(result.feeds.length, 3);
  assert.deepEqual(
    result.feeds.map((feed) => feed.title).sort(),
    ['少数派', '未分组源', '阮一峰'].sort(),
  );
  const sspai = result.feeds.find((feed) => feed.title === '少数派');
  assert.equal(sspai.url, 'https://sspai.com/feed');
  assert.equal(sspai.siteUrl, 'https://sspai.com');
  assert.equal(sspai.folder, '科技');
  const ruanyifeng = result.feeds.find((feed) => feed.title === '阮一峰');
  // 契约：folder 取最近一层非订阅 outline，因此嵌套在「阅读 → 子分组」下时归入「子分组」
  assert.equal(ruanyifeng.folder, '子分组');
  const loose = result.feeds.find((feed) => feed.title === '未分组源');
  assert.equal(loose.folder, '');
  // folders 应包含所有出现过的非订阅 outline 名，包括空分组、嵌套分组与无 xmlUrl 的空 outline
  assert.deepEqual(result.folders.sort(), ['空分组', '空地址', '子分组', '科技', '阅读'].sort());
});

test('parseOpml 对重复 URL 去重（规范化后）', () => {
  const result = parseOpml(SAMPLE);
  const urls = result.feeds.map((feed) => feed.url);
  assert.equal(new Set(urls).size, urls.length);
  assert.equal(urls.filter((url) => url.includes('sspai.com')).length, 1);
});

test('parseOpml 对无效 XML / 非 OPML 抛出中文 OpmlParseError', () => {
  assert.throws(() => parseOpml(''), OpmlParseError);
  assert.throws(() => parseOpml('<not-opml><body></body></not-opml>'), OpmlParseError);
  assert.throws(() => parseOpml('<opml><body><outline'), OpmlParseError);
  assert.throws(() => parseOpml('plain text'), OpmlParseError);
});

test('buildOpml 按 folderId 嵌套、未知分组归入未分组，并可被 parseOpml 往返解析', () => {
  const feeds = [
    { id: 'f1', title: '少数派 & 科技', url: 'https://sspai.com/feed', siteUrl: 'https://sspai.com', folderId: 'folder_tech' },
    { id: 'f2', title: '阮一峰', url: 'https://www.ruanyifeng.com/blog/atom.xml', siteUrl: 'https://www.ruanyifeng.com/blog/', folderId: 'folder_read' },
    { id: 'f3', title: '未分组源', url: 'https://example.com/rss.xml', siteUrl: '', folderId: null },
    { id: 'f4', title: '孤儿分组', url: 'https://orphan.example/feed', siteUrl: '', folderId: 'missing_folder' },
  ];
  const folders = [
    { id: 'folder_read', name: '阅读', order: 2 },
    { id: 'folder_tech', name: '科技', order: 1 },
    { id: 'folder_empty', name: '空分组', order: 3 },
  ];
  const xml = buildOpml({ feeds, folders, title: '拾光 <测试> & 导出' });
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<opml version="2\.0">/);
  assert.match(xml, /dateCreated/);
  assert.match(xml, /拾光 &lt;测试&gt; &amp; 导出/);
  assert.match(xml, /少数派 &amp; 科技/);
  // 转义后的 XML 可被重新解析
  const parsed = parseOpml(xml);
  assert.equal(parsed.feeds.length, 4);
  assert.equal(parsed.feeds.find((f) => f.title === '少数派 & 科技').folder, '科技');
  assert.equal(parsed.feeds.find((f) => f.title === '阮一峰').folder, '阅读');
  // 注意：直接构建的「阅读」是单层分组；上面的 SAMPLE 是嵌套分组，取最近一层「子分组」。
  assert.equal(parsed.feeds.find((f) => f.title === '未分组源').folder, '');
  assert.equal(parsed.feeds.find((f) => f.title === '孤儿分组').folder, '');
  assert.deepEqual(parsed.folders.sort(), ['空分组', '科技', '阅读'].sort());
  assert.equal(parsed.title, '拾光 <测试> & 导出');
});

test('buildOpml 兼容 feeds[].folder + 字符串数组 folders', () => {
  const xml = buildOpml({
    feeds: [
      { title: 'A', url: 'https://a.example/feed', folder: '技术' },
      { title: 'B', url: 'https://b.example/feed', folder: '' },
    ],
    folders: ['技术'],
    title: '兼容导出',
  });
  const parsed = parseOpml(xml);
  assert.equal(parsed.feeds.length, 2);
  assert.equal(parsed.feeds.find((f) => f.title === 'A').folder, '技术');
  assert.equal(parsed.feeds.find((f) => f.title === 'B').folder, '');
  assert.ok(parsed.folders.includes('技术'));
});

test('buildOpml 空数据也能生成合法 OPML', () => {
  const xml = buildOpml({ feeds: [], folders: [], title: '空导出' });
  const parsed = parseOpml(xml);
  assert.equal(parsed.feeds.length, 0);
  assert.equal(parsed.folders.length, 0);
  assert.equal(parsed.title, '空导出');
});
