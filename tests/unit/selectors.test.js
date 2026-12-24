import test from 'node:test';
import assert from 'node:assert/strict';

import {
  READ_LATER_FEED_ID,
  READ_LATER_TITLE,
  UNCATEGORIZED_ID,
} from '../../src/core/constants.js';
import {
  computeCounts,
  filterArticles,
  findNeighborArticle,
  getReadLaterFeed,
  getReadLaterGroupName,
  groupFeeds,
  matchesQuery,
  readLaterFolderId,
  sortArticles,
  withReadLaterFeed,
} from '../../src/core/selectors.js';

const feeds = [
  { id: 'f_tech', title: '科技周刊', folderId: 'folder_tech', createdAt: 1 },
  { id: 'f_design', title: 'Design Notes', folderId: 'folder_design', createdAt: 2 },
  { id: 'f_loose', title: '随笔', folderId: null, createdAt: 3 },
  { id: 'f_orphan', title: '旧分组里的源', folderId: 'folder_missing', createdAt: 4 },
];

const folders = [
  { id: 'folder_design', name: '设计', order: 2, createdAt: 2 },
  { id: 'folder_tech', name: '科技', order: 1, createdAt: 1 },
];

const articles = [
  {
    id: 'a1',
    feedId: 'f_tech',
    title: 'AI 助手正在改变阅读方式',
    summary: '从 RSS 到智能摘要',
    contentText: '这是一篇关于 AI 与阅读的长文。',
    author: '林间',
    publishedAt: 1000,
    read: 0,
    starred: 1,
    categories: ['AI'],
  },
  {
    id: 'a2',
    feedId: 'f_tech',
    title: '本周开源项目精选',
    summary: '十个值得关注的项目',
    contentText: 'GitHub 上的新项目。',
    author: '',
    publishedAt: 3000,
    read: 1,
    starred: 0,
    categories: [],
  },
  {
    id: 'a3',
    feedId: 'f_design',
    title: 'Typography for screens',
    summary: '屏幕排版指南',
    contentText: 'Good typography is invisible.',
    author: 'Mia',
    publishedAt: 2000,
    read: 0,
    starred: 0,
    categories: ['design'],
  },
  {
    id: 'a4',
    feedId: 'f_loose',
    title: '冬日的读书笔记',
    summary: '关于慢下来',
    contentText: '窗外下着雨。',
    author: '',
    publishedAt: 4000,
    read: 1,
    starred: 1,
    categories: [],
  },
];

test('computeCounts 统计总量、未读、收藏与按订阅/分组计数', () => {
  const counts = computeCounts(feeds, articles, folders);
  assert.equal(counts.all, 4);
  assert.equal(counts.unread, 2);
  assert.equal(counts.starred, 2);
  assert.equal(counts.read, 2);
  assert.deepEqual(counts.byFeed.f_tech, { all: 2, unread: 1, starred: 1, read: 1 });
  assert.deepEqual(counts.byFeed.f_design, { all: 1, unread: 1, starred: 0, read: 0 });
  assert.deepEqual(counts.byFeed.f_loose, { all: 1, unread: 0, starred: 1, read: 1 });
  assert.deepEqual(counts.byFolder.folder_tech, { all: 2, unread: 1, starred: 1, read: 1 });
  assert.deepEqual(counts.byFolder.folder_design, { all: 1, unread: 1, starred: 0, read: 0 });
  assert.deepEqual(counts.byFolder[UNCATEGORIZED_ID], { all: 1, unread: 0, starred: 1, read: 1 });
});

test('groupFeeds 按分组排序并将缺失分组归入未分组', () => {
  const grouped = groupFeeds(feeds, folders);
  assert.deepEqual(grouped.folders.map((folder) => folder.name), ['科技', '设计']);
  assert.deepEqual(grouped.folders[0].feeds.map((feed) => feed.id), ['f_tech']);
  assert.deepEqual(grouped.folders[1].feeds.map((feed) => feed.id), ['f_design']);
  assert.deepEqual(grouped.uncategorized.map((feed) => feed.id).sort(), ['f_loose', 'f_orphan']);
});

test('filterArticles 支持视图、订阅、分组、搜索与排序', () => {
  assert.deepEqual(filterArticles(articles, { view: 'all' }).map((a) => a.id), ['a4', 'a2', 'a3', 'a1']);
  assert.deepEqual(filterArticles(articles, { view: 'unread' }).map((a) => a.id), ['a3', 'a1']);
  assert.deepEqual(filterArticles(articles, { view: 'starred' }).map((a) => a.id), ['a4', 'a1']);
  assert.deepEqual(filterArticles(articles, { view: 'read' }).map((a) => a.id), ['a4', 'a2']);
  assert.deepEqual(filterArticles(articles, { view: 'all', feedId: 'f_tech' }).map((a) => a.id), ['a2', 'a1']);
  assert.deepEqual(
    filterArticles(articles, { view: 'all', folderId: 'folder_tech', feeds, folders }).map((a) => a.id),
    ['a2', 'a1'],
  );
  assert.deepEqual(
    filterArticles(articles, { view: 'all', folderId: UNCATEGORIZED_ID, feeds, folders }).map((a) => a.id),
    ['a4'],
  );
  assert.deepEqual(filterArticles(articles, { view: 'all', sort: 'oldest' }).map((a) => a.id), ['a1', 'a3', 'a2', 'a4']);
  assert.deepEqual(filterArticles(articles, { view: 'all', query: 'AI' }).map((a) => a.id), ['a1']);
  assert.deepEqual(filterArticles(articles, { view: 'all', query: 'typography' }).map((a) => a.id), ['a3']);
  assert.deepEqual(filterArticles(articles, { view: 'all', feeds, query: '科技周刊' }).map((a) => a.id), ['a2', 'a1']);
  assert.deepEqual(filterArticles(articles, { view: 'all', query: '不存在的关键词' }), []);
  assert.deepEqual(
    filterArticles(articles, { view: 'unread', feedId: 'f_tech', query: 'AI' }).map((a) => a.id),
    ['a1'],
  );
});

test('matchesQuery 支持多词与分类、作者搜索', () => {
  const feedMap = new Map(feeds.map((feed) => [feed.id, feed]));
  assert.equal(matchesQuery(articles[0], '林间 AI', feedMap), true);
  assert.equal(matchesQuery(articles[0], 'AI 不存在', feedMap), false);
  assert.equal(matchesQuery(articles[2], 'design mia', feedMap), true);
  assert.equal(matchesQuery(articles[2], '  ', feedMap), true);
});

test('sortArticles 不修改原数组', () => {
  const original = articles.map((article) => article.id);
  const sorted = sortArticles(articles, 'oldest');
  assert.deepEqual(sorted.map((article) => article.id), ['a1', 'a3', 'a2', 'a4']);
  assert.deepEqual(articles.map((article) => article.id), original);
});

test('findNeighborArticle 处理边界与未找到', () => {
  const list = sortArticles(articles, 'newest');
  assert.equal(findNeighborArticle(list, 'a4', 1)?.id, 'a2');
  assert.equal(findNeighborArticle(list, 'a4', -1), null);
  assert.equal(findNeighborArticle(list, 'a1', -1)?.id, 'a3');
  assert.equal(findNeighborArticle(list, 'a1', 1), null);
  assert.equal(findNeighborArticle(list, 'a2', 1)?.id, 'a3');
  assert.equal(findNeighborArticle(list, 'missing', 1)?.id, 'a4');
  assert.equal(findNeighborArticle(list, 'missing', -1)?.id, 'a1');
  assert.equal(findNeighborArticle([], 'a1', 1), null);
});

/* ------------------------------------------------------------------ */
/* 稍后阅读                                                            */
/* ------------------------------------------------------------------ */

const laterFeed = {
  id: READ_LATER_FEED_ID,
  title: READ_LATER_TITLE,
  builtin: true,
  color: '#c96f43',
  folderId: null,
  url: '',
  createdAt: 0,
};

const laterArticles = [
  {
    id: 'l1',
    feedId: READ_LATER_FEED_ID,
    title: '稍后阅读：分组内的网页',
    summary: '来自 example.com',
    savedFolderId: 'folder_tech',
    publishedAt: 5000,
    read: 0,
    starred: 0,
  },
  {
    id: 'l2',
    feedId: READ_LATER_FEED_ID,
    title: '稍后阅读：未分组的网页',
    summary: '来自 example.org',
    savedFolderId: null,
    publishedAt: 6000,
    read: 1,
    starred: 1,
  },
  {
    id: 'l3',
    feedId: READ_LATER_FEED_ID,
    title: '稍后阅读：分组已删除的网页',
    summary: '来自 example.net',
    savedFolderId: 'folder_missing',
    publishedAt: 7000,
    read: 0,
    starred: 0,
  },
];

const allArticles = [...articles, ...laterArticles];
const laterFeeds = withReadLaterFeed(feeds, allArticles);

test('readLaterFolderId / getReadLaterGroupName 解析分组与已删除分组', () => {
  assert.equal(readLaterFolderId(laterArticles[0], folders), 'folder_tech');
  assert.equal(readLaterFolderId(laterArticles[1], folders), UNCATEGORIZED_ID);
  assert.equal(readLaterFolderId(laterArticles[2], folders), UNCATEGORIZED_ID);
  assert.equal(readLaterFolderId(articles[0], folders), null);
  assert.equal(readLaterFolderId(laterArticles[1]), UNCATEGORIZED_ID);
  assert.equal(getReadLaterGroupName(laterArticles[0], folders), '科技');
  assert.equal(getReadLaterGroupName(laterArticles[1], folders), '未分组');
  assert.equal(getReadLaterGroupName(laterArticles[2], folders), '未分组');
});

test('withReadLaterFeed 仅在存在稍后阅读文章时追加虚拟订阅源，且不重复', () => {
  const decorated = withReadLaterFeed(feeds, allArticles);
  assert.equal(decorated.length, feeds.length + 1);
  const virtual = decorated.at(-1);
  assert.equal(virtual.id, READ_LATER_FEED_ID);
  assert.equal(virtual.title, READ_LATER_TITLE);
  assert.equal(virtual.builtin, true);
  assert.equal(getReadLaterFeed(allArticles).id, READ_LATER_FEED_ID);
  assert.equal(getReadLaterFeed(articles), null);
  assert.deepEqual(withReadLaterFeed(feeds, articles), feeds);
  assert.equal(withReadLaterFeed(decorated, allArticles).length, decorated.length);
});

test('computeCounts 统计稍后阅读：按 savedFolderId 归入分组并输出 laterByFolder', () => {
  const counts = computeCounts(laterFeeds, allArticles, folders);
  assert.equal(counts.all, 7);
  assert.equal(counts.unread, 4);
  assert.equal(counts.read, 3);
  assert.equal(counts.starred, 3);
  assert.deepEqual(counts.readLater, { all: 3, unread: 2, starred: 1, read: 1 });
  assert.deepEqual(counts.byFeed[READ_LATER_FEED_ID], { all: 3, unread: 2, starred: 1, read: 1 });
  assert.deepEqual(counts.byFolder.folder_tech, { all: 3, unread: 2, starred: 1, read: 1 });
  assert.deepEqual(counts.byFolder.folder_design, { all: 1, unread: 1, starred: 0, read: 0 });
  assert.deepEqual(counts.byFolder[UNCATEGORIZED_ID], { all: 3, unread: 1, starred: 2, read: 2 });
  assert.deepEqual(counts.laterByFolder.folder_tech, { all: 1, unread: 1, starred: 0, read: 0 });
  assert.deepEqual(counts.laterByFolder[UNCATEGORIZED_ID], { all: 2, unread: 1, starred: 1, read: 1 });
  assert.equal(counts.laterByFolder.folder_design, undefined);
});

test('groupFeeds 不把稍后阅读虚拟订阅源放进订阅树', () => {
  const grouped = groupFeeds(laterFeeds, folders);
  assert.deepEqual(grouped.folders[0].feeds.map((feed) => feed.id), ['f_tech']);
  assert.deepEqual(grouped.uncategorized.map((feed) => feed.id).sort(), ['f_loose', 'f_orphan']);
  assert(!grouped.uncategorized.some((feed) => feed.id === READ_LATER_FEED_ID));
});

test('filterArticles 支持稍后阅读视图、分组筛选、普通分组包含保存页与搜索', () => {
  const base = { feeds: laterFeeds, folders };
  assert.deepEqual(filterArticles(allArticles, { ...base, view: 'read_later' }).map((a) => a.id), ['l3', 'l2', 'l1']);
  assert.deepEqual(
    filterArticles(allArticles, { ...base, view: 'read_later', laterFolderId: 'folder_tech' }).map((a) => a.id),
    ['l1'],
  );
  assert.deepEqual(
    filterArticles(allArticles, { ...base, view: 'read_later', laterFolderId: UNCATEGORIZED_ID }).map((a) => a.id),
    ['l3', 'l2'],
  );
  assert.deepEqual(filterArticles(allArticles, { ...base, feedId: READ_LATER_FEED_ID }).map((a) => a.id), ['l3', 'l2', 'l1']);
  // 普通分组视图同时包含该分组的订阅文章与保存到该分组的稍后阅读
  assert.deepEqual(
    filterArticles(allArticles, { ...base, folderId: 'folder_tech' }).map((a) => a.id),
    ['l1', 'a2', 'a1'],
  );
  assert.deepEqual(
    filterArticles(allArticles, { ...base, folderId: UNCATEGORIZED_ID }).map((a) => a.id),
    ['l3', 'l2', 'a4'],
  );
  assert.deepEqual(
    filterArticles(allArticles, { ...base, view: 'unread' }).map((a) => a.id),
    ['l3', 'l1', 'a3', 'a1'],
  );
  assert.deepEqual(filterArticles(allArticles, { ...base, query: '稍后阅读' }).map((a) => a.id), ['l3', 'l2', 'l1']);
  // 即使调用方未传入 feeds，稍后阅读文章也能按虚拟来源名搜索
  assert.deepEqual(
    filterArticles(allArticles, { view: 'read_later', query: '稍后阅读' }).map((a) => a.id),
    ['l3', 'l2', 'l1'],
  );
});
