/**
 * 后台 Service Worker 集成测试（Node 环境）：
 * 用假的 chrome API + 内存 fetch 路由 + fake-indexeddb 驱动真实的消息处理逻辑，
 * 验证添加订阅、刷新、条件请求、OPML 导入导出、角标与通知等核心链路。
 */
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  bulkUpdateArticles,
  getAllArticles,
  getArticle,
  getArticlesByFeed,
  getFeed,
  getFeeds,
  getFolders,
  resetDatabase,
  saveFeed,
  saveFolder,
  updateArticle,
} from '../../src/core/db.js';
import { READ_LATER_FEED_ID, UNCATEGORIZED_ID } from '../../src/core/constants.js';
import { parseOpml } from '../../src/core/opml.js';

/* ------------------------------------------------------------------ */
/* Chrome API 桩                                                       */
/* ------------------------------------------------------------------ */

const state = {
  listener: null,
  routes: new Map(),
  broadcasts: [],
  badgeCalls: [],
  notifications: [],
  tabs: [],
  settings: {},
  storageListeners: [],
};

function resetHarness() {
  state.routes.clear();
  state.broadcasts.length = 0;
  state.badgeCalls.length = 0;
  state.notifications.length = 0;
  state.tabs.length = 0;
  state.settings = {};
}

function makeChromeStub() {
  const noopEvent = () => ({ addListener() {}, removeListener() {} });
  return {
    runtime: {
      id: 'test-extension-id',
      lastError: undefined,
      getURL: (path) => `chrome-extension://test-extension-id/${path}`,
      sendMessage: async (message) => {
        state.broadcasts.push(message);
        return undefined;
      },
      onMessage: {
        addListener(fn) {
          state.listener = fn;
        },
      },
      onInstalled: noopEvent(),
      onStartup: noopEvent(),
    },
    action: {
      setBadgeText: async ({ text }) => {
        state.badgeCalls.push({ type: 'text', text });
      },
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {},
      setTitle: async () => {},
    },
    alarms: {
      clear: async () => true,
      create: async () => {},
      onAlarm: noopEvent(),
    },
    storage: {
      local: {
        get: async (key) => (key in state.settings ? { [key]: state.settings[key] } : {}),
        set: async (obj) => {
          Object.assign(state.settings, obj);
        },
      },
      onChanged: {
        addListener(fn) {
          state.storageListeners.push(fn);
        },
        removeListener() {},
      },
    },
    contextMenus: {
      removeAll: (cb) => cb?.(),
      create: (_options, cb) => cb?.(),
      onClicked: noopEvent(),
    },
    commands: { onCommand: noopEvent() },
    notifications: {
      create: async (id, options) => {
        state.notifications.push({ id, ...options });
      },
      clear: (_id, cb) => cb?.(),
      onClicked: noopEvent(),
      onButtonClicked: noopEvent(),
    },
    tabs: {
      create: async (options) => {
        state.tabs.push(options);
        return { id: 1, ...options };
      },
    },
  };
}

globalThis.chrome = makeChromeStub();
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input?.url;
  const handler = state.routes.get(url);
  if (!handler) return new Response('not found', { status: 404, statusText: 'Not Found' });
  return handler(init);
};

// 导入即注册后台监听器与消息处理器
await import('../../src/background.js');

/* ------------------------------------------------------------------ */
/* 辅助函数                                                            */
/* ------------------------------------------------------------------ */

function send(type, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!state.listener) {
      reject(new Error('后台消息监听器未注册'));
      return;
    }
    const handled = state.listener({ type, payload }, { id: 'test-extension-id' }, (response) => {
      if (response?.ok) resolve(response.data);
      else reject(new Error(response?.error || '未知错误'));
    });
    if (handled !== true) reject(new Error(`消息类型未被处理：${type}`));
  });
}

function rssXml({ title = '测试订阅', link = 'https://example.com', items = [] } = {}) {
  const itemXml = items
    .map(
      (item) => `
      <item>
        <title><![CDATA[${item.title}]]></title>
        <link>${item.link}</link>
        <guid isPermaLink="false">${item.guid}</guid>
        <pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>
        <description><![CDATA[${item.summary || '摘要'}]]></description>
        <content:encoded><![CDATA[${item.contentHtml || `<p>${item.summary || '摘要'}</p>`}]]></content:encoded>
      </item>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${title}</title>
    <link>${link}</link>
    <description>用于后台测试的订阅源</description>
    ${itemXml}
  </channel>
</rss>`;
}

function feedResponse(xml, { etag = '', contentType = 'application/rss+xml; charset=utf-8', status = 200 } = {}) {
  const headers = { 'Content-Type': contentType };
  if (etag) headers.ETag = etag;
  return new Response(status === 304 ? null : xml, { status, headers });
}

const baseItems = [
  {
    guid: 'post-1',
    title: '第一篇：慢下来读一篇文章',
    link: 'https://example.com/post-1',
    publishedAt: new Date('2026-12-20T08:00:00+08:00').getTime(),
    summary: '这是第一篇的摘要。',
    contentHtml: '<p>这是第一篇的正文内容，包含 <strong>加粗</strong> 与 <a href="/post-1">链接</a>。</p>',
  },
  {
    guid: 'post-2',
    title: '第二篇：关于 RSS 的一切',
    link: 'https://example.com/post-2',
    publishedAt: new Date('2026-12-21T08:00:00+08:00').getTime(),
    summary: '这是第二篇的摘要。',
    contentHtml: '<p>这是第二篇的正文内容。</p>',
  },
];

beforeEach(async () => {
  resetHarness();
  await resetDatabase();
});

/* ------------------------------------------------------------------ */
/* 测试                                                                */
/* ------------------------------------------------------------------ */

test('PROBE_FEED 自动发现网站订阅源，ADD_FEED 写入订阅与文章并更新角标', async () => {
  const base = 'http://bg-add.test';
  const feedUrl = `${base}/site/feed.xml`;
  state.routes.set(`${base}/site`, () =>
    new Response(
      `<!doctype html><html><head><title>示例站点</title><link rel="alternate" type="application/rss+xml" title="示例站点 RSS" href="/site/feed.xml"></head><body>hello</body></html>`,
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    ),
  );
  state.routes.set(feedUrl, () => feedResponse(rssXml({ title: '示例站点 RSS', items: baseItems }), { etag: '"v1"' }));

  const probe = await send('probeFeed', { url: `${base}/site` });
  assert.equal(probe.kind, 'feed');
  assert.equal(probe.feed.title, '示例站点 RSS');
  assert.equal(probe.itemCount, 2);
  assert.equal(probe.items.length, 2);
  assert.equal(probe.feed.url, feedUrl);

  const added = await send('addFeed', { url: probe.feed.url });
  assert.equal(added.alreadyExists, false);
  assert.equal(added.added, 2);
  assert.equal(added.feed.title, '示例站点 RSS');
  assert.equal(added.feed.url, feedUrl);
  assert.equal(added.feed.lastError, '');

  const feeds = await getFeeds();
  assert.equal(feeds.length, 1);
  const articles = await getArticlesByFeed(added.feed.id);
  assert.equal(articles.length, 2);
  assert.ok(articles.every((article) => article.read === 0 && article.starred === 0));
  assert.equal(articles.find((a) => a.guid === 'post-1').link, 'https://example.com/post-1');
  assert.equal(articles.find((a) => a.guid === 'post-1').author, '');

  assert.equal(state.badgeCalls.at(-1)?.text, '2');
  assert.ok(state.broadcasts.some((message) => message.type === 'dataChanged' && message.payload?.reason === 'add'));

  // 重复添加：不重复写入
  const duplicate = await send('addFeed', { url: feedUrl });
  assert.equal(duplicate.alreadyExists, true);
  assert.equal((await getFeeds()).length, 1);
  assert.equal((await getArticlesByFeed(added.feed.id)).length, 2);
});

test('ADD_FEED 遇到多个候选源时返回 needsChoice，指定候选后可订阅', async () => {
  const base = 'http://bg-multi.test';
  const aUrl = `${base}/feeds/a.xml`;
  const bUrl = `${base}/feeds/b.xml`;
  state.routes.set(`${base}/discover`, () =>
    new Response(
      `<!doctype html><html><head>
        <link rel="alternate" type="application/rss+xml" title="源 A" href="/feeds/a.xml">
        <link rel="alternate" type="application/atom+xml" title="源 B" href="/feeds/b.xml">
      </head><body>discover</body></html>`,
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    ),
  );
  state.routes.set(aUrl, () => feedResponse(rssXml({ title: '源 A', items: [baseItems[0]] })));
  state.routes.set(bUrl, () => feedResponse(rssXml({ title: '源 B', items: [baseItems[1]] })));

  const probe = await send('probeFeed', { url: `${base}/discover` });
  assert.equal(probe.kind, 'candidates');
  assert.equal(probe.candidates.length, 2);
  assert.deepEqual(probe.candidates.map((c) => c.url).sort(), [aUrl, bUrl].sort());

  const choice = await send('addFeed', { url: `${base}/discover` });
  assert.equal(choice.needsChoice, true);
  assert.equal(choice.candidates.length, 2);
  assert.equal((await getFeeds()).length, 0);

  const added = await send('addFeed', { url: bUrl });
  assert.equal(added.added, 1);
  assert.equal(added.feed.title, '源 B');
  assert.equal((await getFeeds()).length, 1);
});

test('REFRESH_ALL 新增文章、保留已读/收藏/全文缓存，并支持 ETag 304', async () => {
  const base = 'http://bg-refresh.test';
  const feedUrl = `${base}/feed.xml`;
  let version = 1;
  let items = [...baseItems];
  state.routes.set(feedUrl, (init) => {
    const etag = `"v${version}"`;
    if (init.headers?.['If-None-Match'] === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return feedResponse(rssXml({ title: '刷新测试源', items }), { etag });
  });

  const added = await send('addFeed', { url: feedUrl });
  const feedId = added.feed.id;
  const [first, second] = (await getArticlesByFeed(feedId)).sort((a, b) => a.publishedAt - b.publishedAt);
  assert.equal(first.guid, 'post-1');

  // 模拟用户已读、收藏、缓存全文
  await updateArticle(first.id, { read: 1, readAt: 123456, starred: 1 });
  await updateArticle(first.id, {
    fullContentHtml: '<p>已缓存的全文</p>',
    fullContentText: '已缓存的全文',
    fullContentFetchedAt: 999,
  });

  // 第二次刷新：无新文章，命中 304
  const noChange = await send('refreshAll', { reason: 'manual' });
  assert.equal(noChange.added, 0);
  assert.equal(noChange.failed, 0);
  assert.equal(noChange.feeds.length, 1);
  const feedAfter304 = await getFeed(feedId);
  assert.equal(feedAfter304.lastError, '');
  assert.ok(feedAfter304.lastFetchedAt > 0);

  // 服务端新增一篇
  version = 2;
  items = [
    ...baseItems,
    {
      guid: 'post-3',
      title: '第三篇：刚刚发布的新文章',
      link: 'https://example.com/post-3',
      publishedAt: new Date('2026-12-22T09:00:00+08:00').getTime(),
      summary: '新文章摘要。',
      contentHtml: '<p>新文章正文。</p>',
    },
  ];
  const refreshed = await send('refreshAll', { reason: 'manual' });
  assert.equal(refreshed.added, 1);
  assert.equal(refreshed.failed, 0);
  assert.equal(refreshed.newArticles.length, 1);
  assert.equal(refreshed.newArticles[0].title, '第三篇：刚刚发布的新文章');

  const after = await getArticlesByFeed(feedId);
  assert.equal(after.length, 3);
  const kept = after.find((a) => a.id === first.id);
  assert.equal(kept.read, 1);
  assert.equal(kept.starred, 1);
  assert.equal(kept.readAt, 123456);
  assert.equal(kept.fullContentHtml, '<p>已缓存的全文</p>');
  assert.equal(kept.fullContentFetchedAt, 999);
  const newArticle = after.find((a) => a.guid === 'post-3');
  assert.equal(newArticle.read, 0);
  assert.equal(newArticle.starred, 0);
  assert.equal(newArticle.feedId, feedId);
  // 第一篇已读、第二篇未读、第三篇未读 => 2 篇未读
  assert.equal(state.badgeCalls.at(-1)?.text, '2');
  assert.ok(state.broadcasts.some((message) => message.type === 'dataChanged' && message.payload?.reason === 'refresh'));
});

test('单个订阅失败不影响其他订阅，lastError 被记录并可恢复', async () => {
  const base = 'http://bg-error.test';
  const okUrl = `${base}/ok.xml`;
  const badUrl = `${base}/bad.xml`;
  let badShouldFail = true;
  state.routes.set(okUrl, () => feedResponse(rssXml({ title: '正常源', items: [baseItems[0]] })));
  state.routes.set(badUrl, () =>
    badShouldFail
      ? new Response('boom', { status: 500, statusText: 'Internal Server Error' })
      : feedResponse(rssXml({ title: '恢复源', items: [baseItems[1]] })),
  );

  const okAdded = await send('addFeed', { url: okUrl });
  await assert.rejects(() => send('addFeed', { url: badUrl }), /HTTP 500|服务器出错/);
  assert.equal((await getFeeds()).length, 1);

  // 直接创建一个指向 badUrl 的订阅（模拟曾经成功、之后失败）
  const badFeed = {
    ...okAdded.feed,
    id: 'f_bad_manual',
    url: badUrl,
    title: '会失败的源',
    etag: '',
    lastModified: '',
  };
  await saveFeed(badFeed);

  const refreshed = await send('refreshAll', { reason: 'manual' });
  assert.equal(refreshed.failed, 1);
  assert.equal(refreshed.added, 0);
  const bad = await getFeed('f_bad_manual');
  assert.match(bad.lastError, /HTTP 500|服务器出错/);
  assert.equal((await getFeed(okAdded.feed.id)).lastError, '');

  badShouldFail = false;
  const recovered = await send('refreshFeed', { feedId: 'f_bad_manual' });
  assert.equal(recovered.failed, 0);
  assert.equal(recovered.added, 1);
  const fixed = await getFeed('f_bad_manual');
  assert.equal(fixed.lastError, '');
  assert.equal((await getArticlesByFeed('f_bad_manual')).length, 1);
});

test('IMPORT_OPML 创建分组、跳过重复、汇总失败；EXPORT_OPML 可往返解析', async () => {
  const base = 'http://bg-opml.test';
  const existingUrl = `${base}/feeds/existing.xml`;
  const newA = `${base}/feeds/a.xml`;
  const newB = `${base}/feeds/b.xml`;
  state.routes.set(existingUrl, () => feedResponse(rssXml({ title: '已订阅', items: [baseItems[0]] })));
  state.routes.set(newA, () => feedResponse(rssXml({ title: '技术源', items: [baseItems[0]] })));
  state.routes.set(newB, () => feedResponse(rssXml({ title: '阅读源', items: [baseItems[1]] })));

  const existing = await send('addFeed', { url: existingUrl });
  assert.equal(existing.added, 1);

  const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>导入测试</title></head>
  <body>
    <outline text="技术" title="技术">
      <outline type="rss" text="技术源" title="技术源" xmlUrl="${newA}" htmlUrl="https://example.com/a"/>
      <outline type="rss" text="已订阅" title="已订阅" xmlUrl="${existingUrl}" htmlUrl="https://example.com/existing"/>
    </outline>
    <outline text="阅读" title="阅读">
      <outline type="rss" text="阅读源" title="阅读源" xmlUrl="${newB}" htmlUrl="https://example.com/b"/>
    </outline>
    <outline type="rss" text="坏订阅" title="坏订阅" xmlUrl="${base}/feeds/missing.xml"/>
  </body>
</opml>`;

  const result = await send('importOpml', { xml: opml });
  assert.equal(result.imported, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.foldersCreated, 2);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /404|不存在/);

  const folders = await getFolders();
  assert.deepEqual(folders.map((f) => f.name).sort(), ['技术', '阅读'].sort());
  const feeds = await getFeeds();
  assert.equal(feeds.length, 3);
  const tech = feeds.find((f) => f.title === '技术源');
  const reading = feeds.find((f) => f.title === '阅读源');
  assert.equal(tech.folderId, folders.find((f) => f.name === '技术').id);
  assert.equal(reading.folderId, folders.find((f) => f.name === '阅读').id);
  assert.equal((await getArticlesByFeed(tech.id)).length, 1);
  assert.equal((await getArticlesByFeed(reading.id)).length, 1);

  const exported = await send('exportOpml', {});
  assert.match(exported.filename, /^shiguang-rss-\d{8}\.opml$/);
  assert.match(exported.xml, /<opml version="2\.0">/);
  const roundTrip = parseOpml(exported.xml);
  assert.equal(roundTrip.feeds.length, 3);
  const titles = roundTrip.feeds.map((f) => f.title).sort();
  assert.deepEqual(titles, ['已订阅', '技术源', '阅读源'].sort());
  assert.equal(roundTrip.feeds.find((f) => f.title === '技术源').folder, '技术');
});

test('SYNC_BADGE 反映未读变化；定时刷新发现新文章时发送汇总通知', async () => {
  const base = 'http://bg-notify.test';
  const feedUrl = `${base}/feed.xml`;
  let items = [baseItems[0]];
  state.routes.set(feedUrl, () => feedResponse(rssXml({ title: '通知测试源', items })));

  const added = await send('addFeed', { url: feedUrl });
  const feedId = added.feed.id;
  assert.equal((await send('syncBadge', {})).unread, 1);

  const [article] = await getArticlesByFeed(feedId);
  await bulkUpdateArticles([article.id], { read: 1, readAt: Date.now() });
  assert.equal((await send('syncBadge', {})).unread, 0);
  assert.equal(state.badgeCalls.at(-1)?.text, '');

  // 恢复未读，并让服务端新增一篇文章；模拟定时刷新
  await bulkUpdateArticles([article.id], { read: 0, readAt: 0 });
  items = [...items, baseItems[1]];
  state.broadcasts.length = 0;
  const result = await send('refreshAll', { reason: 'alarm' });
  assert.equal(result.added, 1);
  assert.equal(state.notifications.length, 1);
  assert.match(state.notifications[0].title, /1 篇新文章/);
  assert.match(state.notifications[0].message, /通知测试源/);
  assert.equal(state.notifications[0].iconUrl, 'chrome-extension://test-extension-id/assets/icons/icon128.png');

  // 手动刷新不发送系统通知
  state.notifications.length = 0;
  state.routes.set(feedUrl, () =>
    feedResponse(rssXml({ title: '通知测试源', items: [...items, { ...baseItems[1], guid: 'post-9', title: '手动刷新新增', link: 'https://example.com/post-9' }] })),
  );
  const manual = await send('refreshAll', { reason: 'manual' });
  assert.equal(manual.added, 1);
  assert.equal(state.notifications.length, 0);
});

/* ------------------------------------------------------------------ */
/* 稍后阅读                                                            */
/* ------------------------------------------------------------------ */

test('ADD_READ_LATER 保存网页到指定分组，同 URL 再次添加只更新分组并保留阅读状态', async () => {
  await saveFolder({ id: 'folder_later', name: '阅读', order: 1, createdAt: Date.now() });
  state.broadcasts.length = 0;
  const url = 'https://example.com/articles/later-1?utm=x#section';
  const first = await send('addReadLater', { url, title: '稍后要读的文章', folderId: 'folder_later' });
  assert.equal(first.alreadyExists, false);
  assert.equal(first.article.feedId, READ_LATER_FEED_ID);
  assert.equal(first.article.savedFolderId, 'folder_later');
  assert.equal(first.article.title, '稍后要读的文章');
  assert.equal(first.article.link, 'https://example.com/articles/later-1?utm=x');
  assert.equal(first.article.summary, '来自 example.com');
  assert.equal(first.article.read, 0);
  assert.equal(first.article.starred, 0);
  assert.equal(first.article.fullContentHtml, '');
  assert.equal(first.folderId, 'folder_later');
  assert.ok(first.article.publishedAt > 0 && first.article.savedAt > 0);
  // 不创建真实订阅源，不会进入刷新 / 管理 / OPML
  assert.equal((await getFeeds()).length, 0);
  assert.equal((await getAllArticles()).length, 1);
  assert.equal(state.badgeCalls.at(-1)?.text, '1');
  assert.ok(
    state.broadcasts.some(
      (message) =>
        message.type === 'dataChanged' &&
        message.payload?.reason === 'readLater' &&
        message.payload?.action === 'added',
    ),
  );

  // 已读 + 收藏后再次保存到未分组：不重复写入、不丢失状态
  await bulkUpdateArticles([first.article.id], { read: 1, starred: 1, readAt: Date.now() });
  const second = await send('addReadLater', { url, title: '更新后的标题', folderId: UNCATEGORIZED_ID });
  assert.equal(second.alreadyExists, true);
  assert.equal(second.updated, true);
  assert.equal(second.article.id, first.article.id);
  assert.equal(second.article.title, '更新后的标题');
  assert.equal(second.article.savedFolderId, null);
  assert.equal(second.article.read, 1);
  assert.equal(second.article.starred, 1);
  assert.equal(second.folderId, UNCATEGORIZED_ID);
  assert.equal((await getAllArticles()).length, 1);
  assert.equal((await getFeeds()).length, 0);

  // 不存在的分组回退到未分组；空标题回退到域名
  const third = await send('addReadLater', { url: 'https://example.org/a-page', title: '', folderId: 'missing-folder' });
  assert.equal(third.article.savedFolderId, null);
  assert.equal(third.article.title, 'example.org');

  await assert.rejects(() => send('addReadLater', { url: 'javascript:alert(1)' }), /http/);
  assert.equal((await getAllArticles()).length, 2);
});

test('ENRICH_READ_LATER 保存正文快照、摘要、作者与首图，并保留分组和阅读状态', async () => {
  const added = await send('addReadLater', {
    url: 'https://example.com/posts/enrich-me',
    title: '网页原始标题',
    folderId: null,
  });
  const id = added.article.id;
  await bulkUpdateArticles([id], { starred: 1 });
  state.broadcasts.length = 0;

  const contentHtml =
    '<p>第一段正文，用来验证全文快照。</p><p><img src="https://example.com/cover.png" alt="封面"></p><p>第二段正文。</p>';
  const enriched = await send('enrichReadLater', {
    articleId: id,
    title: '提取后的标题',
    contentHtml,
    contentText: '第一段正文，用来验证全文快照。 第二段正文。',
    excerpt: '简短摘要',
    byline: '作者甲',
    fetchedAt: 123456789,
  });
  const article = enriched.article;
  assert.equal(article.id, id);
  assert.equal(article.title, '提取后的标题');
  assert.equal(article.author, '作者甲');
  assert.equal(article.summary, '简短摘要');
  assert.equal(article.contentHtml, '<p>简短摘要</p>');
  assert.equal(article.contentText, '简短摘要');
  assert.equal(article.fullContentHtml, contentHtml);
  assert.equal(article.fullContentText, '第一段正文，用来验证全文快照。 第二段正文。');
  assert.equal(article.fullContentTitle, '提取后的标题');
  assert.equal(article.fullContentByline, '作者甲');
  assert.equal(article.fullContentFetchedAt, 123456789);
  assert.equal(article.fullContentError, '');
  assert.equal(article.image, 'https://example.com/cover.png');
  assert.ok(article.readingTime > 0);
  assert.equal(article.starred, 1);
  assert.equal(article.savedFolderId, null);
  assert.equal(article.link, 'https://example.com/posts/enrich-me');
  assert.equal((await getArticle(id)).fullContentHtml, contentHtml);
  assert.ok(
    state.broadcasts.some(
      (message) =>
        message.type === 'dataChanged' &&
        message.payload?.reason === 'readLater' &&
        message.payload?.action === 'enriched',
    ),
  );

  // 空正文、未知文章应报错
  await assert.rejects(() => send('enrichReadLater', { articleId: id, contentHtml: '   ' }), /正文/);
  await assert.rejects(() => send('enrichReadLater', { articleId: 'not-exist', contentHtml: '<p>x</p>' }), /不存在/);
});

test('REMOVE_READ_LATER 删除保存的文章并更新角标；重复移除报错', async () => {
  const added = await send('addReadLater', { url: 'https://example.com/posts/remove-me', title: '待移除' });
  const id = added.article.id;
  assert.equal((await getAllArticles()).length, 1);
  assert.equal(state.badgeCalls.at(-1)?.text, '1');
  state.broadcasts.length = 0;

  const removed = await send('removeReadLater', { articleId: id });
  assert.equal(removed.removed, true);
  assert.equal(removed.articleId, id);
  assert.equal(await getArticle(id), undefined);
  assert.equal((await getAllArticles()).length, 0);
  assert.equal((await getFeeds()).length, 0);
  assert.equal(state.badgeCalls.at(-1)?.text, '');
  assert.ok(
    state.broadcasts.some(
      (message) =>
        message.type === 'dataChanged' &&
        message.payload?.reason === 'readLater' &&
        message.payload?.action === 'removed',
    ),
  );
  await assert.rejects(() => send('removeReadLater', { articleId: id }), /不存在/);
});
