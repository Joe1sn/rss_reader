/**
 * 拾光 RSS — E2E 本地 mock HTTP 服务
 *
 * 完全本地、无外网依赖，提供：
 *   - RSS 2.0 / Atom 1.0 / RDF (RSS 1.0) / JSON Feed 1.1 订阅源
 *   - 带 <link rel="alternate"> 的网站首页（单候选）与多候选发现页
 *   - 文章全文页（懒加载图片、相对链接、长文、代码块、表格），用于全文提取
 *   - OPML 导入夹具（含已订阅、待导入、404 失效源）
 *   - 动态新增文章：server.addArticle() 或 POST /api/articles
 *   - ETag / Last-Modified 与 If-None-Match / If-Modified-Since 条件请求（304）
 *   - 请求日志与统计（server.requests / server.stats），供测试断言
 *
 * 用法：
 *   const server = await startMockServer();
 *   server.url; server.feedUrl('weekly'); server.addArticle('dynamic');
 *   await server.close();
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { FEEDS, SITE, DYNAMIC_NEW_ARTICLE } from './mock-content.mjs';
import { mediaSvg } from './mock-media.mjs';

const MIME = {
  rss: 'application/rss+xml; charset=utf-8',
  atom: 'application/atom+xml; charset=utf-8',
  rdf: 'application/rdf+xml; charset=utf-8',
  json: 'application/feed+json; charset=utf-8',
};

const FEED_BY_PATH = new Map(Object.values(FEEDS).map((f) => [f.path, f.key]));
const ARTICLE_BY_SLUG = new Map();
for (const feed of Object.values(FEEDS)) {
  for (const article of feed.articles) {
    ARTICLE_BY_SLUG.set(article.slug, { feedKey: feed.key, article });
  }
}

/* ────────────────────────── 文本工具 ────────────────────────── */

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cdata(value) {
  return `<![CDATA[${String(value ?? '').replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

function rfc822(iso) {
  return new Date(iso).toUTCString();
}

function isoDate(iso) {
  return new Date(iso).toISOString();
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

/** 把正文里的 {{base}} 替换成 mock 服务器地址。 */
function renderHtml(html, base) {
  return String(html || '').replaceAll('{{base}}', base);
}

/** 文章全文页：图片改为 data-src 懒加载、站内链接改为相对地址，验证 sanitize 重写。 */
function toPageBody(html, base) {
  return renderHtml(html, base)
    .replaceAll('src="' + base + '/media/', 'data-src="/media/')
    .replaceAll('href="' + base + '/articles/', 'href="/articles/')
    .replaceAll('href="' + base + '/feeds/', 'href="/feeds/');
}

function formatDateLabel(iso) {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${y} 年 ${m} 月 ${day} 日`;
}

function stripTags(html) {
  return String(html || '')
    .replace(/<figure>[\s\S]*?<\/figure>/g, ' ')
    .replace(/<pre>[\s\S]*?<\/pre>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function xmlHead() {
  return '<?xml version="1.0" encoding="UTF-8"?>\n';
}

/* ────────────────────────── 订阅源渲染 ────────────────────────── */

function itemContent(feed, article, base) {
  const rendered = renderHtml(article.body, base);
  return article.short ? `<p>${escapeHtml(article.summary)}</p>` : rendered;
}

function renderRss(feed, articles, base, { withContent = true } = {}) {
  const sorted = [...articles].sort((a, b) => new Date(b.date) - new Date(a.date));
  const latest = sorted[0]?.date || new Date().toISOString();
  const items = sorted
    .map((article) => {
      const link = `${base}/articles/${article.slug}`;
      const contentHtml = itemContent(feed, article, base);
      return [
        '    <item>',
        `      <title>${escapeXml(article.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="false">shiguang-${feed.key}-${article.slug}</guid>`,
        `      <pubDate>${rfc822(article.date)}</pubDate>`,
        `      <dc:creator>${escapeXml(article.author)}</dc:creator>`,
        ...article.categories.map((c) => `      <category>${escapeXml(c)}</category>`),
        `      <description>${escapeXml(article.summary)}</description>`,
        withContent ? `      <content:encoded>${cdata(contentHtml)}</content:encoded>` : '',
        `      <enclosure url="${escapeXml(base + article.image)}" type="image/svg+xml" length="0"/>`,
        '    </item>',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

  return `${xmlHead()}<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>${escapeXml(feed.title)}</title>
    <link>${escapeXml(base + feed.sitePath)}</link>
    <atom:link href="${escapeXml(base + feed.path)}" rel="self" type="application/rss+xml"/>
    <description>${escapeXml(feed.description)}</description>
    <language>${escapeXml(feed.language || 'zh-CN')}</language>
    <lastBuildDate>${rfc822(latest)}</lastBuildDate>
    <image>
      <url>${escapeXml(base + feed.cover)}</url>
      <title>${escapeXml(feed.title)}</title>
      <link>${escapeXml(base + feed.sitePath)}</link>
    </image>
${items}
  </channel>
</rss>
`;
}

function renderAtom(feed, articles, base) {
  const sorted = [...articles].sort((a, b) => new Date(b.date) - new Date(a.date));
  const latest = sorted[0]?.date || new Date().toISOString();
  const entries = sorted
    .map((article) => {
      const link = `${base}/articles/${article.slug}`;
      const contentHtml = itemContent(feed, article, base);
      return [
        '  <entry>',
        `    <id>tag:shiguang.local,2026:${feed.key}-${article.slug}</id>`,
        `    <title>${escapeXml(article.title)}</title>`,
        `    <link rel="alternate" type="text/html" href="${escapeXml(link)}"/>`,
        `    <published>${isoDate(article.date)}</published>`,
        `    <updated>${isoDate(article.date)}</updated>`,
        `    <author><name>${escapeXml(article.author)}</name></author>`,
        ...article.categories.map((c) => `    <category term="${escapeXml(c)}"/>`),
        `    <summary type="text">${escapeXml(article.summary)}</summary>`,
        `    <content type="html">${escapeXml(contentHtml)}</content>`,
        '  </entry>',
      ].join('\n');
    })
    .join('\n');

  return `${xmlHead()}<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${escapeXml(feed.language || 'zh-CN')}">
  <id>${escapeXml(base + feed.path)}</id>
  <title>${escapeXml(feed.title)}</title>
  <subtitle>${escapeXml(feed.description)}</subtitle>
  <link rel="alternate" type="text/html" href="${escapeXml(base + feed.sitePath)}"/>
  <link rel="self" type="application/atom+xml" href="${escapeXml(base + feed.path)}"/>
  <updated>${isoDate(latest)}</updated>
  <icon>${escapeXml(base + feed.icon)}</icon>
  <logo>${escapeXml(base + feed.cover)}</logo>
  <author><name>${escapeXml(feed.author)}</name></author>
${entries}
</feed>
`;
}

function renderRdf(feed, articles, base) {
  const sorted = [...articles].sort((a, b) => new Date(b.date) - new Date(a.date));
  const latest = sorted[0]?.date || new Date().toISOString();
  const seq = sorted.map((a) => `      <rdf:li rdf:resource="${escapeXml(`${base}/articles/${a.slug}`)}"/>`).join('\n');
  const items = sorted
    .map((article) => {
      const link = `${base}/articles/${article.slug}`;
      const contentHtml = itemContent(feed, article, base);
      return [
        `  <item rdf:about="${escapeXml(link)}">`,
        `    <title>${escapeXml(article.title)}</title>`,
        `    <link>${escapeXml(link)}</link>`,
        `    <description>${escapeXml(article.summary)}</description>`,
        `    <content:encoded>${cdata(contentHtml)}</content:encoded>`,
        `    <dc:date>${isoDate(article.date)}</dc:date>`,
        `    <dc:creator>${escapeXml(article.author)}</dc:creator>`,
        ...article.categories.map((c) => `    <dc:subject>${escapeXml(c)}</dc:subject>`),
        `    <media:content url="${escapeXml(base + article.image)}" medium="image"/>`,
        '  </item>',
      ].join('\n');
    })
    .join('\n');

  return `${xmlHead()}<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/">
  <channel rdf:about="${escapeXml(base + feed.path)}">
    <title>${escapeXml(feed.title)}</title>
    <link>${escapeXml(base + feed.sitePath)}</link>
    <description>${escapeXml(feed.description)}</description>
    <dc:language>${escapeXml(feed.language || 'zh-CN')}</dc:language>
    <dc:date>${isoDate(latest)}</dc:date>
    <items>
      <rdf:Seq>
${seq}
      </rdf:Seq>
    </items>
    <image rdf:resource="${escapeXml(base + feed.cover)}"/>
  </channel>
  <image rdf:about="${escapeXml(base + feed.cover)}">
    <title>${escapeXml(feed.title)}</title>
    <url>${escapeXml(base + feed.cover)}</url>
    <link>${escapeXml(base + feed.sitePath)}</link>
  </image>
${items}
</rdf:RDF>
`;
}

function renderJson(feed, articles, base) {
  const sorted = [...articles].sort((a, b) => new Date(b.date) - new Date(a.date));
  const items = sorted.map((article) => {
    let contentHtml = itemContent(feed, article, base);
    // 仅这一篇故意使用相对图片地址，验证 feed 解析器按 item.link / 站点地址解析相对 URL。
    if (article.slug === 'letter-02-small-things') {
      contentHtml = contentHtml.replaceAll(`${base}/media/`, '/media/');
    }
    return {
      id: `shiguang-${feed.key}-${article.slug}`,
      url: `${base}/articles/${article.slug}`,
      title: article.title,
      summary: article.summary,
      content_html: contentHtml,
      content_text: stripTags(contentHtml),
      date_published: isoDate(article.date),
      date_modified: isoDate(article.date),
      authors: [{ name: article.author }],
      tags: article.categories,
      image: `${base}${article.image}`,
      attachments: [{ url: `${base}${article.image}`, mime_type: 'image/svg+xml', size_in_bytes: 0 }],
      language: feed.language || 'zh-CN',
    };
  });

  return JSON.stringify(
    {
      version: 'https://jsonfeed.org/version/1.1',
      title: feed.title,
      home_page_url: `${base}${feed.sitePath}`,
      feed_url: `${base}${feed.path}`,
      description: feed.description,
      icon: `${base}${feed.icon}`,
      favicon: `${base}${feed.icon}`,
      language: feed.language || 'zh-CN',
      authors: [{ name: feed.author }],
      items,
    },
    null,
    2
  );
}

function renderFeed(feed, articles, base) {
  switch (feed.format) {
    case 'atom':
      return renderAtom(feed, articles, base);
    case 'rdf':
      return renderRdf(feed, articles, base);
    case 'json':
      return renderJson(feed, articles, base);
    case 'rss':
    default:
      return renderRss(feed, articles, base);
  }
}

/* ────────────────────────── 页面渲染 ────────────────────────── */

function pageShell({ title, description, head = '', body, siteName = SITE.name, logo = '/media/logo-weekly.svg' }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="theme-color" content="#1f4d3d">
  <link rel="icon" type="image/svg+xml" href="${logo}">
  ${head}
  <style>
    :root { --paper:#fbf6ea; --ink:#22302b; --forest:#1f4d3d; --green:#2f7a5f; --clay:#c96f43; --gold:#d9a441; --muted:#6b7a72; }
    * { box-sizing: border-box; }
    html { background: #efe7d8; }
    body { margin:0; color:var(--ink); font-family: Georgia, 'Songti SC', 'SimSun', serif; line-height:1.9; background: var(--paper); }
    .site-header { display:flex; align-items:center; justify-content:space-between; gap:24px; padding:22px 40px; background:var(--forest); color:#f4ecdd; }
    .site-header .brand { display:flex; align-items:center; gap:12px; font-size:22px; font-weight:700; letter-spacing:1px; color:#f4ecdd; text-decoration:none; }
    .site-header .brand img { width:38px; height:38px; border-radius:10px; }
    .site-header nav { display:flex; gap:22px; font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size:14px; }
    .site-header nav a { color:#d8e4dc; text-decoration:none; }
    .site-header nav a:hover { color:#fff; }
    .wrap { max-width: 880px; margin: 0 auto; padding: 56px 28px 80px; }
    .hero h1 { font-size: 44px; line-height:1.3; margin: 0 0 14px; letter-spacing:.5px; }
    .hero .tagline { font-size: 19px; color: var(--muted); margin: 0 0 28px; }
    .hero p { font-size: 18px; }
    .btn { display:inline-block; font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size:15px; padding: 11px 22px; border-radius: 10px; background: var(--clay); color:#fff; text-decoration:none; margin: 8px 10px 8px 0; }
    .btn.secondary { background: transparent; color: var(--forest); border:1px solid #cdbfa6; }
    .feed-cards { display:grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 16px; margin-top: 36px; }
    .feed-card { background:#fffdf7; border:1px solid #e6dcc8; border-radius: 14px; padding: 20px; }
    .feed-card h3 { margin: 0 0 6px; font-size: 19px; }
    .feed-card p { margin: 0 0 10px; font-size: 14px; color: var(--muted); font-family:'Segoe UI','Microsoft YaHei',sans-serif; line-height:1.7; }
    .feed-card a { color: var(--green); font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size: 13px; }
    .article-page { max-width: 760px; margin: 0 auto; padding: 56px 28px 88px; }
    .article-page .kicker { font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size: 13px; letter-spacing: 3px; color: var(--clay); text-transform: uppercase; margin: 0 0 12px; }
    .article-page h1 { font-size: 40px; line-height: 1.32; margin: 0 0 16px; }
    .article-page .dek { font-size: 20px; color: var(--muted); margin: 0 0 20px; line-height:1.7; }
    .article-page .byline { font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size: 14px; color: var(--muted); padding-bottom: 22px; border-bottom: 1px solid #e6dcc8; margin-bottom: 30px; }
    .article-page p { font-size: 18px; margin: 0 0 1.25em; }
    .article-page h2 { font-size: 27px; margin: 1.8em 0 .7em; line-height:1.4; }
    .article-page blockquote { margin: 1.6em 0; padding: 4px 0 4px 22px; border-left: 4px solid var(--clay); color: #4c5a53; font-style: italic; }
    .article-page figure { margin: 2em 0; }
    .article-page figure img { display:block; width: 100%; height: auto; border-radius: 14px; background:#eadfca; }
    .article-page figcaption { font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size: 13px; color: var(--muted); text-align:center; margin-top: 10px; }
    .article-page pre { background: #22302b; color:#f4ecdd; padding: 20px 22px; border-radius: 12px; overflow-x:auto; font-size: 14px; line-height:1.7; font-family: 'Cascadia Code', Consolas, monospace; }
    .article-page code { font-family: 'Cascadia Code', Consolas, monospace; }
    .article-page p code { background:#efe7d8; padding: 2px 6px; border-radius: 5px; font-size: .9em; }
    .article-page ul, .article-page ol { padding-left: 1.4em; margin: 0 0 1.3em; }
    .article-page li { font-size: 18px; margin-bottom: .5em; }
    .article-page a { color: var(--green); text-decoration-thickness: 1px; text-underline-offset: 3px; }
    .article-page .post-footer { margin-top: 40px; padding-top: 22px; border-top: 1px solid #e6dcc8; font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size: 13px; color: var(--muted); }
    .article-page .post-footer .tag { display:inline-block; margin-right:8px; padding: 3px 10px; border-radius: 999px; background:#efe7d8; color:#5c6a63; }
    .related { max-width: 760px; margin: 0 auto 70px; padding: 0 28px; }
    .related h2 { font-size: 22px; border-top: 1px solid #e6dcc8; padding-top: 30px; }
    .related ul { list-style:none; padding:0; }
    .related li { padding: 10px 0; border-bottom: 1px dashed #e6dcc8; }
    .related a { color: var(--forest); text-decoration:none; font-size: 18px; }
    .site-footer { padding: 26px 40px; text-align:center; color:#7b8a82; font-family:'Segoe UI','Microsoft YaHei',sans-serif; font-size: 13px; border-top: 1px solid #e6dcc8; }
    @media (max-width: 640px) { .site-header { padding: 16px 20px; } .site-header nav { display:none; } .article-page { padding: 34px 20px 60px; } .article-page h1 { font-size: 30px; } .hero h1 { font-size: 34px; } }
  </style>
</head>
<body>
${body}
<footer class="site-footer">© 2026 ${escapeHtml(siteName)} · 本地 E2E 测试内容 · 所有文章与图片均由 mock 服务器生成</footer>
</body>
</html>
`;
}

function headerBar(siteName, logo, nav = []) {
  return `<header class="site-header">
  <a class="brand" href="/"><img src="${logo}" alt="${escapeHtml(siteName)} 标志">${escapeHtml(siteName)}</a>
  <nav>${nav.map(([label, href]) => `<a href="${href}">${escapeHtml(label)}</a>`).join('')}</nav>
</header>`;
}

const NAV = [
  ['首页', '/'],
  ['发现订阅', '/discover/'],
  ['设计札记', '/design/'],
  ['阅读室', '/reading/'],
  ['晨间来信', '/letters/'],
];

function renderHomepage() {
  const cards = Object.values(FEEDS)
    .map(
      (feed) => `<div class="feed-card">
      <h3>${escapeHtml(feed.title)}</h3>
      <p>${escapeHtml(feed.description)}</p>
      <a href="${feed.path}">RSS 地址：${feed.path}</a>
    </div>`
    )
    .join('\n');

  return pageShell({
    title: '拾光周刊 — 把世界，收进一个安静的角落',
    description: SITE.description,
    logo: '/media/logo-weekly.svg',
    head: `  <link rel="alternate" type="application/rss+xml" title="拾光周刊 · RSS" href="/feeds/weekly.xml">
  <meta property="og:title" content="拾光周刊 — 把世界，收进一个安静的角落">
  <meta property="og:description" content="${escapeHtml(SITE.description)}">`,
    body: `${headerBar(SITE.name, '/media/logo-weekly.svg', NAV)}
<main class="wrap">
  <section class="hero">
    <p class="kicker" style="font-family:'Segoe UI','Microsoft YaHei',sans-serif;font-size:13px;letter-spacing:3px;color:#c96f43;margin:0 0 12px;">SHIGUANG WEEKLY · 每周精选</p>
    <h1>把世界，收进一个安静的角落</h1>
    <p class="tagline">在信息洪流里，为你留一盏灯。每周精选值得慢读的科技、设计与生活随笔。</p>
    <p>这里没有推荐算法，也没有无尽的刷新。你订阅什么，就收到什么——然后，慢慢读。</p>
    <a class="btn" href="/feeds/weekly.xml">订阅 RSS</a>
    <a class="btn secondary" href="/discover/">浏览全部订阅源</a>
  </section>
  <section class="feed-cards">
${cards}
  </section>
</main>`,
  });
}

function renderDiscoverPage() {
  return pageShell({
    title: '发现订阅 — 拾光周刊',
    description: '拾光周刊旗下的全部订阅源：设计札记、阅读室、晨间来信与拾光实验室。',
    logo: '/media/logo-weekly.svg',
    head: `  <link rel="alternate" type="application/atom+xml" title="设计札记 · Atom" href="/feeds/design.atom">
  <link rel="alternate" type="application/rss+xml" title="阅读室 · RSS 1.0" href="/feeds/notes.rdf">`,
    body: `${headerBar(SITE.name, '/media/logo-weekly.svg', NAV)}
<main class="wrap">
  <section class="hero">
    <p class="kicker" style="font-family:'Segoe UI','Microsoft YaHei',sans-serif;font-size:13px;letter-spacing:3px;color:#c96f43;margin:0 0 12px;">DISCOVER · 多订阅源页面</p>
    <h1>找到你想读的那一份</h1>
    <p class="tagline">这个页面同时提供了两个订阅源：设计札记（Atom）与阅读室（RSS 1.0）。在阅读器里输入本页地址，可以从中挑选一个订阅。</p>
    <p>如果你只想订阅其中一份，也可以直接使用下面的地址。</p>
    <a class="btn" href="/feeds/design.atom">设计札记 · Atom</a>
    <a class="btn secondary" href="/feeds/notes.rdf">阅读室 · RSS 1.0</a>
  </section>
  <section class="feed-cards">
    <div class="feed-card"><h3>设计札记</h3><p>Design Notes · 关于界面、字体与留白的设计随笔。</p><a href="/feeds/design.atom">/feeds/design.atom</a></div>
    <div class="feed-card"><h3>阅读室</h3><p>Reading Room · 慢慢读，比较快。读书笔记与关于注意力的练习。</p><a href="/feeds/notes.rdf">/feeds/notes.rdf</a></div>
  </section>
</main>`,
  });
}

function renderSitePage(feed) {
  return pageShell({
    title: `${feed.title} — 拾光周刊`,
    description: feed.description,
    logo: feed.icon,
    siteName: feed.title,
    head: `  <link rel="alternate" type="${feed.format === 'atom' ? 'application/atom+xml' : 'application/rss+xml'}" title="${escapeHtml(feed.title)} · ${feed.format === 'atom' ? 'Atom' : 'RSS'}" href="${feed.path}">`,
    body: `${headerBar(feed.title, feed.icon, NAV)}
<main class="wrap">
  <section class="hero">
    <h1>${escapeHtml(feed.title)}</h1>
    <p class="tagline">${escapeHtml(feed.description)}</p>
    <p>本页是「${escapeHtml(feed.title)}」的网站首页，提供 ${escapeHtml(feed.format.toUpperCase())} 订阅源。</p>
    <a class="btn" href="${feed.path}">订阅 RSS</a>
  </section>
</main>`,
  });
}

function findArticle(slug) {
  return ARTICLE_BY_SLUG.get(slug) || null;
}

function renderArticlePage(feed, article, base, allFeeds) {
  const pageBody = toPageBody(article.body, base);
  const related = allFeeds
    .flatMap((f) => f.articles.map((a) => ({ feed: f, article: a })))
    .filter((entry) => entry.article.slug !== article.slug)
    .slice(0, 4);

  return pageShell({
    title: `${article.title} — ${feed.title}`,
    description: article.summary,
    logo: feed.icon,
    siteName: feed.title,
    head: `  <meta name="author" content="${escapeHtml(article.author)}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${escapeHtml(article.title)}">
  <meta property="og:description" content="${escapeHtml(article.summary)}">
  <meta property="og:image" content="${escapeHtml(base + article.image)}">
  <meta property="article:published_time" content="${isoDate(article.date)}">
  <link rel="canonical" href="${escapeHtml(`${base}/articles/${article.slug}`)}">`,
    body: `${headerBar(feed.title, feed.icon, NAV)}
<article class="article-page post">
  <header class="post-header">
    <p class="kicker">${escapeHtml(feed.title)} · ${escapeHtml(article.categories.join(' / '))}</p>
    <h1>${escapeHtml(article.title)}</h1>
    <p class="dek">${escapeHtml(article.summary)}</p>
    <p class="byline">文 / ${escapeHtml(article.author)} · ${formatDateLabel(article.date)} · 约 ${Math.max(3, Math.round(stripTags(article.body).length / 350))} 分钟读完</p>
  </header>
  <figure class="hero">
    <img data-src="${escapeHtml(article.image)}" alt="${escapeHtml(article.title)} 题图" loading="lazy">
    <figcaption>题图 · ${escapeHtml(feed.title)}</figcaption>
  </figure>
  <div class="post-content entry-content">
${pageBody}
  </div>
  <footer class="post-footer">
    ${article.categories.map((c) => `<span class="tag">${escapeHtml(c)}</span>`).join('')}
    <span>本文由 ${escapeHtml(feed.title)} 发布 · 本地 E2E 测试文章</span>
  </footer>
</article>
<aside class="related">
  <h2>相关阅读</h2>
  <ul>
    ${related.map(({ feed: f, article: a }) => `<li><a href="/articles/${a.slug}">${escapeHtml(a.title)}</a> <span style="color:#8a8f86;font-size:13px;">· ${escapeHtml(f.title)}</span></li>`).join('\n    ')}
  </ul>
</aside>`,
  });
}

function buildImportOpml(base) {
  return `${xmlHead()}<opml version="2.0">
  <head>
    <title>拾光 RSS · E2E 导入测试</title>
    <dateCreated>Mon, 21 Dec 2026 08:00:00 GMT</dateCreated>
    <ownerName>拾光 QA</ownerName>
  </head>
  <body>
    <outline text="阅读" title="阅读">
      <outline type="rss" text="阅读室" title="阅读室" xmlUrl="${escapeXml(`${base}/feeds/notes.rdf`)}" htmlUrl="${escapeXml(`${base}/reading/`)}"/>
      <outline type="rss" text="晨间来信" title="晨间来信" xmlUrl="${escapeXml(`${base}/feeds/letters.json`)}" htmlUrl="${escapeXml(`${base}/letters/`)}"/>
    </outline>
    <outline text="失效" title="失效">
      <outline type="rss" text="失效订阅" title="失效订阅" xmlUrl="${escapeXml(`${base}/feeds/missing.xml`)}" htmlUrl="${escapeXml(`${base}/missing/`)}"/>
    </outline>
  </body>
</opml>
`;
}

/* ────────────────────────── 服务器 ────────────────────────── */

function cloneInitialFeeds() {
  return structuredClone(FEEDS);
}

/**
 * 启动 mock 服务。
 * @param {{ port?: number, host?: string, quiet?: boolean }} [options]
 */
export async function startMockServer({ port = 0, host = '127.0.0.1', quiet = true } = {}) {
  const state = {
    feeds: cloneInitialFeeds(),
    addedCount: {},
    startedAt: Date.now(),
  };
  const stats = {
    totalRequests: 0,
    feeds: {},
    feedRequests: [],
    articleRequests: [],
    notModified: 0,
    conditional: 0,
  };
  const requests = [];

  let base = '';
  let actualPort = 0;

  function log(...args) {
    if (!quiet) console.log('[mock]', ...args);
  }

  function feedStats(key) {
    if (!stats.feeds[key]) {
      stats.feeds[key] = { requests: 0, conditional: 0, notModified: 0, lastIfNoneMatch: null, lastIfModifiedSince: null, lastStatus: null };
    }
    return stats.feeds[key];
  }

  function articleUrl(slug) {
    return `${base}/articles/${slug}`;
  }

  function addArticle(feedKey, patch = {}) {
    const feed = state.feeds[feedKey];
    if (!feed) throw new Error(`未知订阅源：${feedKey}`);
    const n = (state.addedCount[feedKey] || 0) + 1;
    const isDynamic = feedKey === 'dynamic';
    const defaults = isDynamic
      ? DYNAMIC_NEW_ARTICLE
      : {
          slug: `${feedKey}-new-${n}`,
          title: `新文章：${feed.title} 的更新`,
          author: feed.author || '拾光编辑部',
          date: new Date().toISOString(),
          categories: ['更新'],
          image: feed.cover,
          summary: `${feed.title} 新增了一篇文章，用来验证刷新与增量入库。`,
          body: `<p>这是 ${feed.title} 新增的一篇文章，用来验证刷新与增量入库。</p><p>如果你在列表里看到它，说明后台刷新与页面数据更新工作正常。</p>`,
          short: false,
        };
    const merged = { ...defaults, ...patch };
    let slug = merged.slug || `${feedKey}-new-${n}`;
    if (feed.articles.some((a) => a.slug === slug)) slug = `${slug}-${n}`;
    const article = {
      slug,
      title: merged.title,
      author: merged.author,
      date: merged.date || new Date().toISOString(),
      categories: merged.categories || ['更新'],
      image: merged.image || feed.cover,
      summary: merged.summary,
      short: Boolean(merged.short),
      body: merged.body || merged.contentHtml || `<p>${escapeHtml(merged.summary || '')}</p>`,
    };
    feed.articles.push(article);
    state.addedCount[feedKey] = n;
    log('added article', feedKey, slug);
    return article;
  }

  function reset() {
    state.feeds = cloneInitialFeeds();
    state.addedCount = {};
    stats.totalRequests = 0;
    stats.feeds = {};
    stats.feedRequests = [];
    stats.articleRequests = [];
    stats.notModified = 0;
    stats.conditional = 0;
    requests.length = 0;
    log('state reset');
  }

  function record(entry) {
    stats.totalRequests += 1;
    requests.push({ ...entry, at: Date.now() });
    if (requests.length > 2000) requests.splice(0, requests.length - 2000);
  }

  function send(req, res, { status = 200, headers = {}, body = '' } = {}) {
    const isHead = req.method === 'HEAD';
    const payload = body == null ? '' : body;
    const buffer = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    const finalHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': 'ETag, Last-Modified, Content-Type',
      ...headers,
    };
    if (status !== 304) finalHeaders['Content-Length'] = String(buffer.length);
    res.writeHead(status, finalHeaders);
    if (isHead || status === 304) res.end();
    else res.end(buffer);
    record({
      method: req.method,
      path: req.pathname,
      status,
      ifNoneMatch: req.headers['if-none-match'] || null,
      ifModifiedSince: req.headers['if-modified-since'] || null,
    });
  }

  function sendJson(req, res, data, status = 200) {
    send(req, res, { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(data, null, 2) });
  }

  function sendText(req, res, text, status = 200, contentType = 'text/plain; charset=utf-8') {
    send(req, res, { status, headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' }, body: text });
  }

  function sendHtml(req, res, html, status = 200) {
    send(req, res, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: html });
  }

  async function readBody(req, limit = 1024 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('请求体过大');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    req.pathname = decodeURIComponent(url.pathname);
    const pathname = req.pathname;

    if (req.method === 'OPTIONS') {
      send(req, res, { status: 204 });
      return;
    }

    /* 动态接口 */
    if (pathname === '/api/health') {
      sendJson(req, res, { ok: true, base, feeds: Object.keys(state.feeds) });
      return;
    }
    if (pathname === '/api/state') {
      sendJson(req, res, {
        ok: true,
        base,
        feeds: Object.values(state.feeds).map((f) => ({ key: f.key, title: f.title, path: f.path, count: f.articles.length })),
        stats: { ...stats, feeds: stats.feeds, feedRequests: stats.feedRequests.slice(-50), articleRequests: stats.articleRequests.slice(-50) },
      });
      return;
    }
    if (pathname === '/api/articles' && req.method === 'POST') {
      let payload;
      try {
        payload = JSON.parse((await readBody(req)) || '{}');
      } catch {
        sendJson(req, res, { ok: false, error: '请求体不是合法 JSON' }, 400);
        return;
      }
      const feedKey = payload.feed || 'dynamic';
      if (!state.feeds[feedKey]) {
        sendJson(req, res, { ok: false, error: `未知订阅源：${feedKey}` }, 404);
        return;
      }
      try {
        const article = addArticle(feedKey, {
          slug: payload.slug,
          title: payload.title,
          author: payload.author,
          date: payload.date,
          categories: payload.categories,
          image: payload.image,
          summary: payload.summary,
          body: payload.contentHtml || payload.body,
          short: payload.short,
        });
        sendJson(req, res, { ok: true, article: { slug: article.slug, title: article.title, link: articleUrl(article.slug) } });
      } catch (error) {
        sendJson(req, res, { ok: false, error: error.message }, 500);
      }
      return;
    }
    if (pathname === '/api/reset' && req.method === 'POST') {
      reset();
      sendJson(req, res, { ok: true });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(req, res, 'Method Not Allowed', 405);
      return;
    }

    /* 订阅源 */
    if (pathname.startsWith('/feeds/')) {
      if (pathname === '/feeds/broken.xml') {
        sendText(req, res, '这不是一个订阅源，只是一段普通文本。', 200, 'text/plain; charset=utf-8');
        return;
      }
      if (pathname === '/feeds/missing.xml') {
        sendText(req, res, '404 Not Found：这个订阅源不存在。', 404);
        return;
      }
      const key = FEED_BY_PATH.get(pathname);
      if (!key) {
        sendText(req, res, '404 Not Found：未知订阅源。', 404);
        return;
      }
      const feed = state.feeds[key];
      const body = renderFeed(feed, feed.articles, base);
      const etag = `"${sha1(body).slice(0, 20)}"`;
      const latest = [...feed.articles].sort((a, b) => new Date(b.date) - new Date(a.date))[0]?.date || new Date(state.startedAt).toISOString();
      const lastModified = new Date(latest).toUTCString();
      const inm = req.headers['if-none-match'];
      const ims = req.headers['if-modified-since'];
      const conditional = Boolean(inm || ims);
      const fs = feedStats(key);
      fs.requests += 1;
      fs.lastIfNoneMatch = inm || null;
      fs.lastIfModifiedSince = ims || null;
      let notModified = false;
      if (inm) {
        const tags = String(inm)
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        notModified = tags.includes('*') || tags.some((t) => t === etag || t.replace(/^W\//, '') === etag);
      } else if (ims) {
        const since = new Date(ims).getTime();
        if (Number.isFinite(since) && since >= new Date(lastModified).getTime()) notModified = true;
      }
      if (conditional) {
        stats.conditional += 1;
        fs.conditional += 1;
      }
      stats.feedRequests.push({
        feed: key,
        path: pathname,
        at: Date.now(),
        conditional,
        ifNoneMatch: inm || null,
        ifModifiedSince: ims || null,
        status: notModified ? 304 : 200,
      });
      if (stats.feedRequests.length > 500) stats.feedRequests.splice(0, stats.feedRequests.length - 500);
      if (notModified) {
        stats.notModified += 1;
        fs.notModified += 1;
        fs.lastStatus = 304;
        send(req, res, {
          status: 304,
          headers: { ETag: etag, 'Last-Modified': lastModified, 'Cache-Control': 'no-cache' },
        });
        return;
      }
      fs.lastStatus = 200;
      send(req, res, {
        status: 200,
        headers: {
          'Content-Type': MIME[feed.format] || MIME.rss,
          ETag: etag,
          'Last-Modified': lastModified,
          'Cache-Control': 'no-cache',
        },
        body,
      });
      return;
    }

    /* 网站首页 / 发现页 / 站点首页 */
    if (pathname === '/' || pathname === '/index.html') {
      sendHtml(req, res, renderHomepage());
      return;
    }
    if (pathname === '/discover' || pathname === '/discover/') {
      sendHtml(req, res, renderDiscoverPage());
      return;
    }
    const siteMap = { '/design/': 'design', '/reading/': 'notes', '/letters/': 'letters', '/lab/': 'dynamic' };
    if (siteMap[pathname]) {
      const feed = state.feeds[siteMap[pathname]];
      sendHtml(req, res, renderSitePage(feed));
      return;
    }

    /* 文章全文页 */
    if (pathname.startsWith('/articles/')) {
      const slug = pathname.slice('/articles/'.length).replace(/\/+$/, '');
      let entry = findArticle(slug);
      if (!entry) {
        for (const feed of Object.values(state.feeds)) {
          const article = feed.articles.find((a) => a.slug === slug);
          if (article) {
            entry = { feedKey: feed.key, article };
            break;
          }
        }
      }
      if (!entry) {
        sendText(req, res, '404 Not Found：文章不存在。', 404);
        return;
      }
      const feed = state.feeds[entry.feedKey];
      stats.articleRequests.push({ slug, at: Date.now(), status: 200 });
      if (stats.articleRequests.length > 500) stats.articleRequests.splice(0, stats.articleRequests.length - 500);
      sendHtml(req, res, renderArticlePage(feed, entry.article, base, Object.values(state.feeds)));
      return;
    }

    /* 图片 / 图标 */
    if (pathname.startsWith('/media/')) {
      const name = pathname.slice('/media/'.length).replace(/\.svg$/i, '');
      const svg = mediaSvg(name);
      if (!svg) {
        sendText(req, res, '404 Not Found：图片不存在。', 404);
        return;
      }
      send(req, res, {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
        body: svg,
      });
      return;
    }

    /* OPML 夹具 */
    if (pathname === '/fixtures/import.opml') {
      send(req, res, {
        status: 200,
        headers: { 'Content-Type': 'text/x-opml; charset=utf-8', 'Cache-Control': 'no-store' },
        body: buildImportOpml(base),
      });
      return;
    }

    if (pathname === '/favicon.ico') {
      send(req, res, { status: 204 });
      return;
    }
    if (pathname === '/robots.txt') {
      sendText(req, res, 'User-agent: *\nAllow: /\n');
      return;
    }

    sendText(req, res, `404 Not Found：${pathname}`, 404);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error('[mock] handler error:', error);
      if (!res.headersSent) {
        try {
          send(req, res, { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: `500 Internal Server Error: ${error.message}` });
        } catch {
          res.destroy();
        }
      } else {
        res.destroy();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  actualPort = server.address().port;
  base = `http://${host}:${actualPort}`;

  const api = {
    port: actualPort,
    host,
    base,
    url: base,
    state,
    stats,
    requests,
    startTime: state.startedAt,
    feedUrl(key) {
      const feed = state.feeds[key];
      if (!feed) throw new Error(`未知订阅源：${key}`);
      return base + feed.path;
    },
    feedPath(key) {
      const feed = state.feeds[key];
      if (!feed) throw new Error(`未知订阅源：${key}`);
      return feed.path;
    },
    feedTitle(key) {
      return state.feeds[key]?.title;
    },
    articleUrl,
    addArticle,
    reset,
    buildImportOpml: () => buildImportOpml(base),
    importOpmlUrl: () => `${base}/fixtures/import.opml`,
    feedStats(key) {
      return stats.feeds[key] || { requests: 0, conditional: 0, notModified: 0, lastIfNoneMatch: null, lastIfModifiedSince: null, lastStatus: null };
    },
    requestsFor(pathname) {
      return requests.filter((r) => r.path === pathname);
    },
    /** 轮询等待某个请求出现（如后台刷新发起的条件请求）。 */
    async waitForRequest(predicate, { timeout = 8000, interval = 50 } = {}) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const hit = requests.find((r) => predicate(r));
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, interval));
      }
      return null;
    },
    async close() {
      await new Promise((resolve) => {
        try {
          server.closeAllConnections?.();
        } catch {
          // ignore
        }
        server.close(() => resolve());
      });
    },
  };

  log(`listening on ${base}`);
  return api;
}

export default startMockServer;
