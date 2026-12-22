/**
 * 拾光 RSS — 纯函数选择器：计数、筛选、排序与分组。
 * 不访问数据库或 DOM，方便在页面与测试中复用。
 */

import { UNCATEGORIZED_ID } from './constants.js';
import { normalizeWhitespace, stripHtml } from './utils.js';

/**
 * 统计全部 / 未读 / 收藏 / 已读数量，以及按订阅源、分组的数量。
 * 传入 folders 时，指向已删除分组的订阅会计入“未分组”。
 * @param {Array} feeds
 * @param {Array} articles
 * @param {Array} [folders]
 */
export function computeCounts(feeds = [], articles = [], folders = null) {
  const feedIds = new Set(feeds.map((feed) => feed.id));
  const feedMap = new Map(feeds.map((feed) => [feed.id, feed]));
  const validFolderIds = folders ? new Set(folders.map((folder) => folder.id)) : null;
  const resolveFolderId = (feed) => {
    if (!feed?.folderId) return UNCATEGORIZED_ID;
    if (validFolderIds && !validFolderIds.has(feed.folderId)) return UNCATEGORIZED_ID;
    return feed.folderId;
  };
  const byFeed = {};
  const byFolder = {};

  for (const feed of feeds) {
    byFeed[feed.id] = { all: 0, unread: 0, starred: 0, read: 0 };
    const folderId = resolveFolderId(feed);
    if (!byFolder[folderId]) byFolder[folderId] = { all: 0, unread: 0, starred: 0, read: 0 };
  }

  let unread = 0;
  let starred = 0;
  let read = 0;

  for (const article of articles) {
    const isRead = Boolean(article.read);
    const isStarred = Boolean(article.starred);
    if (isRead) read += 1;
    else unread += 1;
    if (isStarred) starred += 1;

    if (!byFeed[article.feedId]) {
      byFeed[article.feedId] = { all: 0, unread: 0, starred: 0, read: 0 };
    }
    const feedCount = byFeed[article.feedId];
    feedCount.all += 1;
    if (isRead) feedCount.read += 1;
    else feedCount.unread += 1;
    if (isStarred) feedCount.starred += 1;

    if (feedIds.has(article.feedId)) {
      const feed = feedMap.get(article.feedId);
      const folderId = resolveFolderId(feed);
      if (!byFolder[folderId]) byFolder[folderId] = { all: 0, unread: 0, starred: 0, read: 0 };
      const folderCount = byFolder[folderId];
      folderCount.all += 1;
      if (isRead) folderCount.read += 1;
      else folderCount.unread += 1;
      if (isStarred) folderCount.starred += 1;
    }
  }

  return {
    all: articles.length,
    unread,
    starred,
    read,
    byFeed,
    byFolder,
  };
}

/** 将订阅源按分组整理；指向已删除分组的订阅归入未分组。 */
export function groupFeeds(feeds = [], folders = []) {
  const sortedFolders = [...folders].sort(
    (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'),
  );
  const validFolderIds = new Set(sortedFolders.map((folder) => folder.id));
  const sortedFeeds = [...feeds].sort((a, b) =>
    String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'),
  );

  return {
    folders: sortedFolders.map((folder) => ({
      ...folder,
      feeds: sortedFeeds.filter((feed) => feed.folderId === folder.id),
    })),
    uncategorized: sortedFeeds.filter((feed) => !feed.folderId || !validFolderIds.has(feed.folderId)),
  };
}

function articleSearchText(article, feedMap) {
  const feedTitle = feedMap.get(article.feedId)?.title || '';
  const contentText = article.contentText || stripHtml(article.contentHtml || '');
  return normalizeWhitespace(
    [
      article.title,
      article.author,
      article.summary,
      contentText,
      feedTitle,
      ...(Array.isArray(article.categories) ? article.categories : []),
    ]
      .filter(Boolean)
      .join(' '),
  ).toLowerCase();
}

export function matchesQuery(article, query, feedMap = new Map()) {
  const tokens = normalizeWhitespace(query).toLowerCase().split(' ').filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = articleSearchText(article, feedMap);
  return tokens.every((token) => haystack.includes(token));
}

/** 按发布时间排序，返回新数组。 */
export function sortArticles(articles = [], order = 'newest') {
  const direction = order === 'oldest' ? 1 : -1;
  return [...articles].sort((a, b) => {
    const diff = (Number(a.publishedAt) || 0) - (Number(b.publishedAt) || 0);
    if (diff !== 0) return diff * direction;
    const fetched = (Number(a.fetchedAt) || 0) - (Number(b.fetchedAt) || 0);
    if (fetched !== 0) return fetched * direction;
    return String(a.id).localeCompare(String(b.id)) * direction;
  });
}

/**
 * 按当前视图、订阅源 / 分组与搜索词筛选文章。
 * @param {Array} articles
 * @param {object} options
 * @param {'all'|'unread'|'starred'|'read'} [options.view]
 * @param {string|null} [options.feedId]
 * @param {string|null} [options.folderId]
 * @param {Array} [options.feeds]
 * @param {Array} [options.folders] 传入时，指向已删除分组的订阅归入“未分组”
 * @param {string} [options.query]
 * @param {'newest'|'oldest'} [options.sort]
 */
export function filterArticles(articles = [], options = {}) {
  const { view = 'all', feedId = null, folderId = null, feeds = [], folders = null, query = '', sort = 'newest' } = options;
  const feedMap = new Map(feeds.map((feed) => [feed.id, feed]));

  let allowedFeedIds = null;
  if (folderId) {
    const validFolderIds = folders ? new Set(folders.map((folder) => folder.id)) : null;
    allowedFeedIds = new Set(
      feeds
        .filter((feed) => {
          if (!feed.folderId) return folderId === UNCATEGORIZED_ID;
          if (validFolderIds && !validFolderIds.has(feed.folderId)) return folderId === UNCATEGORIZED_ID;
          return feed.folderId === folderId;
        })
        .map((feed) => feed.id),
    );
  }

  const filtered = articles.filter((article) => {
    if (feedId && article.feedId !== feedId) return false;
    if (allowedFeedIds && !allowedFeedIds.has(article.feedId)) return false;
    if (view === 'unread' && article.read) return false;
    if (view === 'starred' && !article.starred) return false;
    if (view === 'read' && !article.read) return false;
    return matchesQuery(article, query, feedMap);
  });

  return sortArticles(filtered, sort);
}

/** 在当前列表中查找相邻文章；找不到当前文章时返回首篇 / 末篇。 */
export function findNeighborArticle(list = [], currentId, direction = 1) {
  if (!list.length) return null;
  const index = list.findIndex((article) => article.id === currentId);
  if (index === -1) return direction < 0 ? list[list.length - 1] : list[0];
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= list.length) return null;
  return list[nextIndex];
}

/** 根据 ID 查找文章在当前列表中的位置。 */
export function findArticleIndex(list = [], articleId) {
  return list.findIndex((article) => article.id === articleId);
}
