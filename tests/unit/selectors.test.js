import test from 'node:test';
import assert from 'node:assert/strict';

import { UNCATEGORIZED_ID } from '../../src/core/constants.js';
import {
  computeCounts,
  filterArticles,
  findNeighborArticle,
  groupFeeds,
  matchesQuery,
  sortArticles,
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
