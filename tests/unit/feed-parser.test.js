/**
 * feed-parser 单元测试：RSS 2.0 / Atom 1.0 / RDF / JSON Feed / 发现 / 探测 / 错误。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FeedParseError,
  discoverFeedsFromHtml,
  looksLikeFeed,
  looksLikeHtml,
  parseFeed,
} from '../../src/core/feed-parser.js';

const NOW = 1700000000000; // 2023-11-14T22:13:20Z

const RSS_2_0 = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:media="http://search.yahoo.com/mrss/"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>拾光测试 &amp; 源</title>
    <link>https://example.com/blog/</link>
    <description><![CDATA[一个 <b>测试</b> 订阅源]]></description>
    <language>zh-CN</language>
    <image>
      <url>/assets/logo.png</url>
      <title>拾光测试</title>
      <link>https://example.com</link>
    </image>
    <item>
      <title><![CDATA[第一篇文章 &amp; 标题]]></title>
      <link>/posts/first</link>
      <guid isPermaLink="false">post-1</guid>
      <pubDate>Mon, 01 Jan 2024 08:00:00 GMT</pubDate>
      <dc:creator>张三</dc:creator>
      <category>科技</category>
      <category>随笔</category>
      <description><![CDATA[<p>摘要 <b>加粗</b></p>]]></description>
      <content:encoded><![CDATA[<p>正文 <a href="/posts/2">下一篇</a></p><img src="/images/cover.jpg" alt="cover">]]></content:encoded>
      <enclosure url="/audio/ep1.mp3" type="audio/mpeg" length="2048"/>
    </item>
    <item>
      <title>第二篇（无 content:encoded）</title>
      <link>https://example.com/posts/second</link>
      <guid>post-2</guid>
      <pubDate>2024-01-02T09:30:00+08:00</pubDate>
      <author>lisi@example.com (李四)</author>
      <description><![CDATA[<p>只有摘要的正文</p>]]></description>
      <media:content url="https://cdn.example.com/second.png" medium="image"/>
    </item>
  </channel>
</rss>`;

const ATOM_1_0 = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">
  <title>Atom 源</title>
  <subtitle>副标题</subtitle>
  <link rel="self" href="https://example.com/atom.xml"/>
  <link rel="alternate" type="text/html" href="/"/>
  <icon>/favicon.ico</icon>
  <entry>
    <id>tag:example.com,2024:entry-1</id>
    <title>Atom 第一篇</title>
    <link rel="alternate" type="text/html" href="/atom/1"/>
    <link rel="enclosure" type="image/jpeg" href="/img/atom-cover.jpg"/>
    <published>2024-03-01T10:00:00Z</published>
    <updated>2024-03-02T10:00:00Z</updated>
    <author><name>Alice</name></author>
    <category term="tech" label="科技"/>
    <category term="news"/>
    <summary type="html">&lt;p&gt;摘要 &lt;b&gt;粗体&lt;/b&gt;&lt;/p&gt;</summary>
    <content type="html">&lt;p&gt;Atom 正文 &lt;a href="/atom/2"&gt;链接&lt;/a&gt;&lt;/p&gt;</content>
  </entry>
  <entry>
    <id>entry-2</id>
    <title>Atom 第二篇（仅 summary）</title>
    <link href="https://example.com/atom/2"/>
    <updated>2024-03-03T10:00:00Z</updated>
    <summary>纯文本摘要，没有正文</summary>
  </entry>
</feed>`;

const RDF_RSS_1_0 = `<?xml version="1.0" encoding="UTF-8"?>
<rdf:RDF
  xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
  xmlns="http://purl.org/rss/1.0/"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel rdf:about="https://example.com">
    <title>RDF 源</title>
    <link>https://example.com</link>
    <description>RDF 描述</description>
    <dc:language>zh</dc:language>
  </channel>
  <item rdf:about="https://example.com/rdf/1">
    <title>RDF 第一篇</title>
    <link>https://example.com/rdf/1</link>
    <dc:date>2024-04-01T00:00:00Z</dc:date>
    <dc:creator>RDF 作者</dc:creator>
    <dc:subject>技术</dc:subject>
    <description>RDF 摘要</description>
    <content:encoded><![CDATA[<p>RDF 正文</p>]]></content:encoded>
  </item>
  <item rdf:about="https://example.com/rdf/2">
    <title>RDF 第二篇</title>
    <link>https://example.com/rdf/2</link>
    <dc:date>2024-04-02T00:00:00Z</dc:date>
    <description>第二篇摘要</description>
  </item>
</rdf:RDF>`;

const JSON_FEED = {
  version: 'https://jsonfeed.org/version/1.1',
  title: 'JSON 源',
  home_page_url: 'https://json.example.com/',
  feed_url: 'https://json.example.com/feed.json',
  description: 'JSON 描述',
  icon: '/icon.png',
  language: 'zh-CN',
  items: [
    {
      id: 'j-1',
      url: '/posts/1',
      title: 'JSON 第一篇',
      content_html: '<p>JSON 正文 <img src="/img/j1.png" alt="j1"></p>',
      summary: 'JSON 摘要',
      date_published: '2024-05-01T00:00:00Z',
      authors: [{ name: 'Carol' }, { name: 'Dave' }],
      tags: ['技术', '生活'],
      attachments: [{ url: '/files/a.pdf', mime_type: 'application/pdf', size_in_bytes: 1234 }],
    },
    {
      id: 2,
      url: 'https://json.example.com/posts/2',
      title: 'JSON 第二篇',
      content_text: '纯文本正文\n\n第二段',
      date_modified: '2024-05-03T00:00:00Z',
      author: { name: 'Eve' },
      image: 'https://cdn.example.com/cover2.png',
    },
    {
      id: 'j-3',
      title: '无链接无日期',
      summary: '仅摘要',
    },
  ],
};

describe('parseFeed — RSS 2.0', () => {
  it('解析 channel、命名空间、CDATA、相对链接与条目字段', () => {
    const result = parseFeed(RSS_2_0, { url: 'https://example.com/feed', now: NOW });

    assert.equal(result.feed.url, 'https://example.com/feed');
    assert.equal(result.feed.title, '拾光测试 & 源');
    assert.equal(result.feed.siteUrl, 'https://example.com/blog');
    assert.equal(result.feed.description, '一个 测试 订阅源');
    assert.equal(result.feed.icon, 'https://example.com/assets/logo.png');
    assert.equal(result.feed.language, 'zh-CN');

    assert.equal(result.items.length, 2);
    // 按发布时间倒序：2024-01-02 在前，2024-01-01 在后
    const [second, first] = result.items;

    assert.equal(second.title, '第二篇（无 content:encoded）');
    assert.equal(second.guid, 'post-2');
    assert.equal(second.link, 'https://example.com/posts/second');
    assert.equal(second.author, 'lisi@example.com (李四)');
    assert.equal(second.publishedAt, Date.parse('2024-01-02T09:30:00+08:00'));
    // 无 content:encoded 时回退到 description
    assert.equal(second.contentHtml, '<p>只有摘要的正文</p>');
    assert.equal(second.contentText, '只有摘要的正文');
    assert.equal(second.summary, '只有摘要的正文');
    assert.equal(second.image, 'https://cdn.example.com/second.png');
    assert.deepEqual(second.enclosures, []);

    assert.equal(first.title, '第一篇文章 & 标题');
    assert.equal(first.guid, 'post-1');
    assert.equal(first.link, 'https://example.com/posts/first');
    assert.equal(first.author, '张三');
    assert.equal(first.publishedAt, Date.parse('Mon, 01 Jan 2024 08:00:00 GMT'));
    assert.equal(first.summary, '摘要 加粗');
    assert.match(first.contentHtml, /<p>正文/);
    // contentHtml 保留原始 HTML（相对链接由 sanitize 阶段重写）
    assert.match(first.contentHtml, /href="\/posts\/2"/);
    assert.equal(first.contentText, '正文 下一篇');
    // 无 media:content / 图片 enclosure 时，取 content 第一张图并转为绝对地址
    assert.equal(first.image, 'https://example.com/images/cover.jpg');
    assert.deepEqual(first.categories, ['科技', '随笔']);
    assert.deepEqual(first.enclosures, [
      { url: 'https://example.com/audio/ep1.mp3', type: 'audio/mpeg', length: 2048 },
    ]);
    assert.equal('_sort' in first, false);
  });

  it('图片优先级：media:content > enclosure 图片 > content 首图 > image 字段', () => {
    const rss = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
      <title>P</title><link>https://e.com</link><description>d</description>
      <item><title>media 优先</title><link>https://e.com/1</link>
        <media:content url="https://cdn.e.com/media.jpg" medium="image"/>
        <enclosure url="https://cdn.e.com/enc.jpg" type="image/jpeg"/>
        <description><![CDATA[<img src="https://cdn.e.com/content.jpg">]]></description>
      </item>
      <item><title>enclosure 优先</title><link>https://e.com/2</link>
        <enclosure url="https://cdn.e.com/enc2.jpg" type="image/jpeg"/>
        <description><![CDATA[<img src="https://cdn.e.com/content2.jpg">]]></description>
      </item>
      <item><title>content 优先于 image 字段</title><link>https://e.com/3</link>
        <description><![CDATA[<img src="https://cdn.e.com/content3.jpg">]]></description>
        <image><url>https://cdn.e.com/field3.jpg</url></image>
      </item>
      <item><title>仅 image 字段</title><link>https://e.com/4</link>
        <description>plain</description>
        <image><url>/field4.jpg</url></image>
      </item>
      <item><title>media 视频不作为图片</title><link>https://e.com/5</link>
        <media:content url="https://cdn.e.com/video.mp4" type="video/mp4"/>
        <description><![CDATA[<img src="https://cdn.e.com/content5.jpg">]]></description>
      </item>
    </channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    const byTitle = Object.fromEntries(items.map((item) => [item.title, item]));
    assert.equal(byTitle['media 优先'].image, 'https://cdn.e.com/media.jpg');
    assert.equal(byTitle['enclosure 优先'].image, 'https://cdn.e.com/enc2.jpg');
    assert.equal(byTitle['content 优先于 image 字段'].image, 'https://cdn.e.com/content3.jpg');
    assert.equal(byTitle['仅 image 字段'].image, 'https://e.com/field4.jpg');
    assert.equal(byTitle['media 视频不作为图片'].image, 'https://cdn.e.com/content5.jpg');
  });

  it('解析纯文本 description 并转义为 HTML', () => {
    const rss = `<rss version="2.0"><channel><title>T</title><link>https://e.com</link><description>d</description>
      <item><title>Plain &amp; Text</title><link>https://e.com/1</link><description>1 &lt; 2 &amp; 3 &gt; 2</description></item>
    </channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    assert.equal(items[0].summary, '1 < 2 & 3 > 2');
    assert.equal(items[0].contentHtml, '<p>1 &lt; 2 &amp; 3 &gt; 2</p>');
    assert.equal(items[0].contentText, '1 < 2 & 3 > 2');
  });

  it('无日期条目回退 now 且排在 dated 条目之后并保持原始顺序', () => {
    const rss = `<rss version="2.0"><channel><title>T</title><link>https://e.com</link><description>d</description>
      <item><title>undated-a</title><link>https://e.com/a</link></item>
      <item><title>old</title><link>https://e.com/old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item>
      <item><title>undated-b</title><link>https://e.com/b</link></item>
      <item><title>new</title><link>https://e.com/new</link><pubDate>Tue, 02 Jan 2024 00:00:00 GMT</pubDate></item>
    </channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    assert.deepEqual(items.map((item) => item.title), ['new', 'old', 'undated-a', 'undated-b']);
    const undated = items.filter((item) => item.title.startsWith('undated'));
    assert.ok(undated.every((item) => item.publishedAt === NOW));
  });

  it('无 guid 时回退到 link 或 title|publishedAt，缺失标题回退“无标题”', () => {
    const rss = `<rss version="2.0"><channel><title>T</title><link>https://e.com</link><description>d</description>
      <item><title>有链接</title><link>https://e.com/with-link</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item>
      <item><title>无链接无 guid</title><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item>
      <item><link>https://e.com/no-title</link></item>
    </channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    const withLink = items.find((item) => item.title === '有链接');
    assert.equal(withLink.guid, 'https://e.com/with-link');
    const noLink = items.find((item) => item.title === '无链接无 guid');
    assert.equal(noLink.guid, `无链接无 guid|${Date.parse('Mon, 01 Jan 2024 00:00:00 GMT')}`);
    const noTitle = items.find((item) => item.link === 'https://e.com/no-title');
    assert.equal(noTitle.title, '无标题');
  });

  it('忽略危险链接与非 http(s) 地址', () => {
    const rss = `<rss version="2.0"><channel><title>T</title><link>https://e.com</link><description>d</description>
      <item><title>bad</title><link>javascript:alert(1)</link><description>d</description>
        <enclosure url="javascript:alert(2)" type="image/png"/>
        <media:content url="data:text/html,<script>alert(3)</script>" medium="image"/>
      </item>
    </channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    assert.equal(items[0].link, '');
    assert.equal(items[0].image, '');
    assert.deepEqual(items[0].enclosures, []);
  });

  it('最多返回 100 条，保留最新的条目', () => {
    const entries = Array.from({ length: 130 }, (_, i) => {
      const date = new Date(NOW - i * 60_000).toUTCString();
      return `<item><title>t${i}</title><link>https://e.com/${i}</link><pubDate>${date}</pubDate></item>`;
    }).join('');
    const rss = `<rss version="2.0"><channel><title>T</title><link>https://e.com</link><description>d</description>${entries}</channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    assert.equal(items.length, 100);
    assert.equal(items[0].title, 't0');
    assert.equal(items[99].title, 't99');
  });
});

describe('parseFeed — Atom 1.0', () => {
  it('解析 feed 元数据、entry、link 选择、author、category 与日期', () => {
    const result = parseFeed(ATOM_1_0, { url: 'https://example.com/atom.xml', now: NOW });

    assert.equal(result.feed.url, 'https://example.com/atom.xml');
    assert.equal(result.feed.title, 'Atom 源');
    assert.equal(result.feed.siteUrl, 'https://example.com');
    assert.equal(result.feed.description, '副标题');
    assert.equal(result.feed.icon, 'https://example.com/favicon.ico');
    assert.equal(result.feed.language, 'zh-CN');

    assert.equal(result.items.length, 2);
    const [second, first] = result.items;

    // entry-2：仅 summary，日期取 updated
    assert.equal(second.guid, 'entry-2');
    assert.equal(second.title, 'Atom 第二篇（仅 summary）');
    assert.equal(second.link, 'https://example.com/atom/2');
    assert.equal(second.publishedAt, Date.parse('2024-03-03T10:00:00Z'));
    assert.equal(second.contentHtml, '<p>纯文本摘要，没有正文</p>');
    assert.equal(second.contentText, '纯文本摘要，没有正文');
    assert.equal(second.summary, '纯文本摘要，没有正文');
    assert.equal(second.author, '');
    assert.equal(second.image, '');

    // entry-1：content 优先；published 优先于 updated
    assert.equal(first.guid, 'tag:example.com,2024:entry-1');
    assert.equal(first.title, 'Atom 第一篇');
    assert.equal(first.link, 'https://example.com/atom/1');
    assert.equal(first.author, 'Alice');
    assert.equal(first.publishedAt, Date.parse('2024-03-01T10:00:00Z'));
    assert.equal(first.summary, '摘要 粗体');
    assert.match(first.contentHtml, /<p>Atom 正文/);
    assert.match(first.contentHtml, /href="\/atom\/2"/);
    assert.equal(first.contentText, 'Atom 正文 链接');
    assert.deepEqual(first.categories, ['科技', 'news']);
    assert.equal(first.image, 'https://example.com/img/atom-cover.jpg');
    assert.deepEqual(first.enclosures, [
      { url: 'https://example.com/img/atom-cover.jpg', type: 'image/jpeg', length: 0 },
    ]);
  });

  it('支持 Atom xhtml content，并可在未传 options.url 时使用 self link', () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
      <title>XHTML 源</title>
      <link rel="self" href="https://x.example.com/feed.xml"/>
      <link rel="alternate" href="https://x.example.com/"/>
      <entry>
        <id>urn:x:1</id>
        <title>XHTML 正文</title>
        <link rel="alternate" href="https://x.example.com/1"/>
        <updated>2024-06-01T00:00:00Z</updated>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>XHTML 段落</p></div></content>
      </entry>
    </feed>`;
    const result = parseFeed(xml, { now: NOW });
    assert.equal(result.feed.url, 'https://x.example.com/feed.xml');
    assert.equal(result.feed.siteUrl, 'https://x.example.com');
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].contentHtml, '<div><p>XHTML 段落</p></div>');
    assert.equal(result.items[0].contentText, 'XHTML 段落');
  });

  it('Atom 日期支持 ISO 8601 与空格分隔变体', () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><title>T</title><link href="https://e.com/"/><entry><id>1</id><title>A</title><updated>2024-05-06 07:08:09</updated></entry></feed>`;
    const { items } = parseFeed(xml, { url: 'https://e.com/atom', now: NOW });
    assert.equal(items[0].publishedAt, Date.parse('2024-05-06T07:08:09'));
  });
});

describe('parseFeed — RDF / RSS 1.0', () => {
  it('解析 rdf:RDF 的 channel 与 item（rdf:about / dc:date / content:encoded）', () => {
    const result = parseFeed(RDF_RSS_1_0, { url: 'https://example.com/rdf', now: NOW });

    assert.equal(result.feed.title, 'RDF 源');
    assert.equal(result.feed.siteUrl, 'https://example.com');
    assert.equal(result.feed.description, 'RDF 描述');
    assert.equal(result.feed.language, 'zh');

    assert.equal(result.items.length, 2);
    const [second, first] = result.items;

    assert.equal(second.guid, 'https://example.com/rdf/2');
    assert.equal(second.title, 'RDF 第二篇');
    assert.equal(second.publishedAt, Date.parse('2024-04-02T00:00:00Z'));
    assert.equal(second.contentHtml, '');
    assert.equal(second.summary, '第二篇摘要');

    assert.equal(first.guid, 'https://example.com/rdf/1');
    assert.equal(first.title, 'RDF 第一篇');
    assert.equal(first.author, 'RDF 作者');
    assert.equal(first.publishedAt, Date.parse('2024-04-01T00:00:00Z'));
    assert.deepEqual(first.categories, ['技术']);
    assert.equal(first.contentHtml, '<p>RDF 正文</p>');
    assert.equal(first.contentText, 'RDF 正文');
    assert.equal(first.summary, 'RDF 摘要');
  });
});

describe('parseFeed — JSON Feed', () => {
  it('解析 JSON Feed 1.1 的 feed 与 items', () => {
    const result = parseFeed(JSON.stringify(JSON_FEED), {
      url: 'https://json.example.com/feed.json',
      contentType: 'application/feed+json',
      now: NOW,
    });

    assert.equal(result.feed.url, 'https://json.example.com/feed.json');
    assert.equal(result.feed.title, 'JSON 源');
    assert.equal(result.feed.siteUrl, 'https://json.example.com');
    assert.equal(result.feed.description, 'JSON 描述');
    assert.equal(result.feed.icon, 'https://json.example.com/icon.png');
    assert.equal(result.feed.language, 'zh-CN');

    assert.equal(result.items.length, 3);
    const [j2, j1, j3] = result.items;

    // j-2：date_modified、legacy author、content_text、image 字段
    assert.equal(j2.guid, '2');
    assert.equal(j2.title, 'JSON 第二篇');
    assert.equal(j2.link, 'https://json.example.com/posts/2');
    assert.equal(j2.author, 'Eve');
    assert.equal(j2.publishedAt, Date.parse('2024-05-03T00:00:00Z'));
    assert.equal(j2.contentHtml, '<p>纯文本正文</p>\n<p>第二段</p>');
    assert.equal(j2.contentText, '纯文本正文 第二段');
    assert.equal(j2.image, 'https://cdn.example.com/cover2.png');

    // j-1：content_html、authors、tags、attachments、content 首图
    assert.equal(j1.guid, 'j-1');
    assert.equal(j1.title, 'JSON 第一篇');
    assert.equal(j1.link, 'https://json.example.com/posts/1');
    assert.equal(j1.author, 'Carol, Dave');
    assert.equal(j1.publishedAt, Date.parse('2024-05-01T00:00:00Z'));
    assert.equal(j1.contentHtml, '<p>JSON 正文 <img src="/img/j1.png" alt="j1"></p>');
    assert.equal(j1.contentText, 'JSON 正文');
    assert.equal(j1.summary, 'JSON 摘要');
    assert.equal(j1.image, 'https://json.example.com/img/j1.png');
    assert.deepEqual(j1.categories, ['技术', '生活']);
    assert.deepEqual(j1.enclosures, [
      { url: 'https://json.example.com/files/a.pdf', type: 'application/pdf', length: 1234 },
    ]);

    // j-3：缺链接、缺日期
    assert.equal(j3.guid, 'j-3');
    assert.equal(j3.link, '');
    assert.equal(j3.publishedAt, NOW);
    assert.equal(j3.image, '');
    assert.equal(j3.summary, '仅摘要');
    assert.equal(j3.contentHtml, '<p>仅摘要</p>');
  });

  it('支持 JSON Feed 1.0，并在未传 options.url 时使用 feed_url', () => {
    const feed = {
      version: 'https://jsonfeed.org/version/1',
      title: 'JSON 1.0',
      feed_url: 'https://old.example.com/feed.json',
      home_page_url: 'https://old.example.com/',
      items: [{ id: 'a', url: 'https://old.example.com/a', title: 'A', content_html: '<p>A</p>' }],
    };
    const result = parseFeed(JSON.stringify(feed), { now: NOW });
    assert.equal(result.feed.url, 'https://old.example.com/feed.json');
    assert.equal(result.feed.siteUrl, 'https://old.example.com');
    assert.equal(result.items[0].title, 'A');
    assert.equal(result.items[0].contentHtml, '<p>A</p>');
  });

  it('无效 JSON / 非 JSON Feed 抛出中文错误', () => {
    assert.throws(
      () => parseFeed('{not valid json', { url: 'https://e.com/feed.json' }),
      (error) => error instanceof FeedParseError && error.code === 'JSON_PARSE_ERROR' && /JSON 解析失败/.test(error.message),
    );
    assert.throws(
      () => parseFeed(JSON.stringify({ hello: 'world' }), { url: 'https://e.com/feed.json' }),
      (error) => error instanceof FeedParseError && error.code === 'NOT_FEED' && /不是有效的 RSS \/ Atom 订阅源/.test(error.message),
    );
    assert.throws(
      () => parseFeed('[1,2,3]', { url: 'https://e.com/feed.json' }),
      (error) => error instanceof FeedParseError && error.code === 'NOT_FEED',
    );
  });
});

describe('parseFeed — 日期与错误处理', () => {
  it('支持 RFC 822、ISO 8601、时间戳与中文日期，非法日期回退 now', () => {
    const rss = `<rss version="2.0"><channel><title>D</title><link>https://e.com</link><description>d</description>
      <item><title>rfc822</title><link>https://e.com/1</link><pubDate>Tue, 02 Jan 2024 03:04:05 +0800</pubDate></item>
      <item><title>iso</title><link>https://e.com/2</link><pubDate>2024-01-03T00:00:00Z</pubDate></item>
      <item><title>seconds</title><link>https://e.com/3</link><pubDate>1700000000</pubDate></item>
      <item><title>chinese</title><link>https://e.com/4</link><pubDate>2024年1月4日 12:00</pubDate></item>
      <item><title>invalid</title><link>https://e.com/5</link><pubDate>not-a-date</pubDate></item>
    </channel></rss>`;
    const { items } = parseFeed(rss, { url: 'https://e.com/feed', now: NOW });
    const byTitle = Object.fromEntries(items.map((item) => [item.title, item.publishedAt]));
    assert.equal(byTitle.rfc822, Date.parse('2024-01-02T03:04:05+08:00'));
    assert.equal(byTitle.iso, Date.parse('2024-01-03T00:00:00Z'));
    assert.equal(byTitle.seconds, 1700000000000);
    assert.equal(byTitle.chinese, Date.UTC(2024, 0, 4, 12, 0, 0));
    assert.equal(byTitle.invalid, NOW);
  });

  it('空内容 / 非订阅源 / 非法 XML 均抛出 FeedParseError 中文错误', () => {
    assert.throws(
      () => parseFeed('   ', { url: 'https://e.com/feed' }),
      (error) => error instanceof FeedParseError && error.code === 'EMPTY' && /为空/.test(error.message),
    );
    assert.throws(
      () => parseFeed('hello world', { url: 'https://e.com/feed' }),
      (error) => error instanceof FeedParseError && error.code === 'NOT_FEED' && /不是有效的 RSS \/ Atom 订阅源/.test(error.message),
    );
    assert.throws(
      () => parseFeed('<html><head><title>Page</title></head><body>hi</body></html>', { url: 'https://e.com/feed' }),
      (error) => error instanceof FeedParseError && error.code === 'NOT_FEED',
    );
    assert.throws(
      () => parseFeed('<rss version="2.0"><channel><title>oops</channel></rss>', { url: 'https://e.com/feed' }),
      (error) => error instanceof FeedParseError && error.code === 'XML_PARSE_ERROR' && /^XML 解析失败：/.test(error.message),
    );
    assert.throws(
      () => parseFeed('<rss version="2.0"></rss>', { url: 'https://e.com/feed' }),
      (error) => error instanceof FeedParseError && error.code === 'NOT_FEED' && /channel/.test(error.message),
    );
    assert.throws(
      () => parseFeed('<unknown><x/></unknown>', { url: 'https://e.com/feed' }),
      (error) => error instanceof FeedParseError && error.code === 'NOT_FEED',
    );
  });

  it('缺少标题时使用站点主机名回退 feed.title', () => {
    const rss = `<rss version="2.0"><channel><link>https://blog.example.com/</link><description>d</description><item><title>x</title><link>https://blog.example.com/1</link></item></channel></rss>`;
    const { feed } = parseFeed(rss, { url: 'https://blog.example.com/feed', now: NOW });
    assert.equal(feed.title, 'blog.example.com');
  });
});

describe('discoverFeedsFromHtml', () => {
  it('从 link rel=alternate 发现 RSS / Atom / JSON Feed 候选并解析相对地址', () => {
    const html = `<!doctype html>
      <html><head>
        <title>我的博客</title>
        <link rel="stylesheet" href="/style.css">
        <link rel="alternate" type="application/rss+xml" title="RSS 订阅" href="/feed">
        <link rel="alternate" type="application/atom+xml" href="https://example.com/atom.xml">
        <link rel="alternate" type="application/feed+json" href="feed.json">
        <link rel="alternate" type="application/rss+xml" title="重复" href="/feed">
        <link rel="alternate" hreflang="en" href="/en/">
        <link rel="alternate" type="text/html" href="/en/">
        <LINK REL="Alternate" TYPE="application/rss+xml" TITLE="A &amp; B" HREF="https://other.example.com/rss">
      </head><body></body></html>`;
    const candidates = discoverFeedsFromHtml(html, 'https://example.com/blog/index.html');
    assert.deepEqual(candidates, [
      { url: 'https://example.com/feed', title: 'RSS 订阅', type: 'application/rss+xml' },
      { url: 'https://example.com/atom.xml', title: '我的博客', type: 'application/atom+xml' },
      { url: 'https://example.com/blog/feed.json', title: '我的博客', type: 'application/feed+json' },
      { url: 'https://other.example.com/rss', title: 'A & B', type: 'application/rss+xml' },
    ]);
  });

  it('无 type 时仅接受看起来像订阅地址的 alternate 链接', () => {
    const html = `<head>
      <link rel="alternate" href="/atom.xml">
      <link rel="alternate" href="/feed/">
      <link rel="alternate" href="/about">
      <link rel="alternate" type="application/xml" href="/sitemap.xml">
    </head>`;
    const candidates = discoverFeedsFromHtml(html, 'https://example.com/');
    assert.deepEqual(candidates.map((item) => item.url), [
      'https://example.com/atom.xml',
      'https://example.com/feed/',
      'https://example.com/sitemap.xml',
    ]);
  });

  it('没有 baseUrl 时只保留绝对地址；没有候选时返回空数组', () => {
    const html = `<link rel="alternate" type="application/rss+xml" href="/feed"><link rel="alternate" type="application/rss+xml" href="https://abs.example.com/rss">`;
    assert.deepEqual(discoverFeedsFromHtml(html, '').map((item) => item.url), ['https://abs.example.com/rss']);
    assert.deepEqual(discoverFeedsFromHtml('<html><head></head><body>no feeds</body></html>', 'https://e.com'), []);
    assert.deepEqual(discoverFeedsFromHtml('', 'https://e.com'), []);
  });
});

describe('looksLikeFeed / looksLikeHtml', () => {
  it('looksLikeFeed 识别 RSS / Atom / RDF / JSON Feed，排除 HTML 与普通文本', () => {
    assert.equal(looksLikeFeed(RSS_2_0), true);
    assert.equal(looksLikeFeed(ATOM_1_0), true);
    assert.equal(looksLikeFeed(RDF_RSS_1_0), true);
    assert.equal(looksLikeFeed(JSON.stringify(JSON_FEED)), true);
    assert.equal(looksLikeFeed('<?xml version="1.0"?><rss version="2.0"><channel/></rss>'), true);
    assert.equal(looksLikeFeed('  <feed xmlns="http://www.w3.org/2005/Atom"></feed>'), true);
    assert.equal(looksLikeFeed('<rss><channel/></rss>', 'text/html'), true);

    assert.equal(looksLikeFeed('<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head></html>'), false);
    assert.equal(looksLikeFeed('<!doctype html><html><body>hi</body></html>'), false);
    assert.equal(looksLikeFeed('hello world'), false);
    assert.equal(looksLikeFeed(''), false);
    assert.equal(looksLikeFeed('{bad json'), false);
    assert.equal(looksLikeFeed('{"hello":1}'), false);
  });

  it('looksLikeHtml 识别 HTML 页面 / 片段，排除订阅源与 JSON', () => {
    assert.equal(looksLikeHtml('<!doctype html><html><head><title>x</title></head><body>hi</body></html>'), true);
    assert.equal(looksLikeHtml('<html><body>hi</body></html>'), true);
    assert.equal(looksLikeHtml('<div><p>hi</p></div>'), true);
    assert.equal(looksLikeHtml('plain', 'text/html; charset=utf-8'), true);
    assert.equal(looksLikeHtml('plain', 'text/plain'), false);

    assert.equal(looksLikeHtml(RSS_2_0), false);
    assert.equal(looksLikeHtml(RSS_2_0, 'text/html'), false);
    assert.equal(looksLikeHtml(ATOM_1_0), false);
    assert.equal(looksLikeHtml(RDF_RSS_1_0), false);
    assert.equal(looksLikeHtml(JSON.stringify(JSON_FEED)), false);
    assert.equal(looksLikeHtml(''), false);
  });
});
