/**
 * 拾光 RSS — 纯函数选择器：计数、筛选、排序与分组。
 * 不访问数据库或 DOM，方便在页面与测试中复用。
 */

import {
  READ_LATER_FEED_ID,
  READ_LATER_TITLE,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_LABEL,
} from './constants.js';
import { normalizeWhitespace, stripHtml } from './utils.js';

/**
 * 稍后阅读文章所属分组（解析到未分组 / 有效分组）。
 * 仅对 feedId === READ_LATER_FEED_ID 的文章有意义。
 */
export function readLaterFolderId(article, folders = null) {
  if (!article || article.feedId !== READ_LATER_FEED_ID) return null;
  const raw = article.savedFolderId || '';
  if (!raw) return UNCATEGORIZED_ID;
  if (Array.isArray(folders)) {
    if (!folders.some((folder) => folder.id === raw)) return UNCATEGORIZED_ID;
  }
  return raw;
}

/** 稍后阅读文章的所属分组名称（用于列表 / 阅读区标签）。 */
export function getReadLaterGroupName(article, folders = []) {
  const folderId = readLaterFolderId(article, folders);
  if (!folderId || folderId === UNCATEGORIZED_ID) return UNCATEGORIZED_LABEL;
  return folders.find((folder) => folder.id === folderId)?.name || UNCATEGORIZED_LABEL;
}

/** 生成内存中的“稍后阅读”虚拟订阅源；没有任何收藏页时返回 null。 */
export function getReadLaterFeed(articles = []) {
  const count = articles.filter((article) => article?.feedId === READ_LATER_FEED_ID).length;
  if (!count) return null;
  return {
    id: READ_LATER_FEED_ID,
    title: READ_LATER_TITLE,
    url: '',
    siteUrl: '',
    description: '在文章网页点击扩展图标保存，稍后再看',
    folderId: null,
    color: '#c96f43',
    builtin: true,
    createdAt: 0,
  };
}

/**
 * 页面展示用的订阅源列表：在有稍后阅读文章时追加虚拟订阅源。
 * 不写回数据库，因此不会出现在刷新、管理订阅或 OPML 中。
 */
export function withReadLaterFeed(feeds = [], articles = []) {
  const list = Array.isArray(feeds) ? [...feeds] : [];
  if (list.some((feed) => feed?.id === READ_LATER_FEED_ID)) return list;
  const later = getReadLaterFeed(articles);
  if (later) list.push(later);
  return list;
}

/**
 * 统计全部 / 未读 / 收藏 / 已读数量，以及按订阅源、分组的数量。
 * 传入 folders 时，指向已删除分组的订阅会计入“未分组”。
 * 稍后阅读文章按其 savedFolderId 归入分组（不按虚拟订阅源）。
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
  const laterByFolder = {};
  const emptyBucket = () => ({ all: 0, unread: 0, starred: 0, read: 0 });

  for (const feed of feeds) {
    byFeed[feed.id] = emptyBucket();
    // 虚拟的稍后阅读源不参与分组初始化，避免把未分组计数虚增
    if (feed.id === READ_LATER_FEED_ID || feed.builtin) continue;
    const folderId = resolveFolderId(feed);
    if (!byFolder[folderId]) byFolder[folderId] = emptyBucket();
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

    if (!byFeed[article.feedId]) byFeed[article.feedId] = emptyBucket();
    const feedCount = byFeed[article.feedId];
    feedCount.all += 1;
    if (isRead) feedCount.read += 1;
    else feedCount.unread += 1;
    if (isStarred) feedCount.starred += 1;

    let folderId = null;
    if (article.feedId === READ_LATER_FEED_ID) {
      folderId = readLaterFolderId(article, folders);
      if (!laterByFolder[folderId]) laterByFolder[folderId] = emptyBucket();
      const laterCount = laterByFolder[folderId];
      laterCount.all += 1;
      if (isRead) laterCount.read += 1;
      else laterCount.unread += 1;
      if (isStarred) laterCount.starred += 1;
    } else if (feedIds.has(article.feedId)) {
      const feed = feedMap.get(article.feedId);
      if (feed?.builtin) continue;
      folderId = resolveFolderId(feed);
    }
    if (!folderId) continue;
    if (!byFolder[folderId]) byFolder[folderId] = emptyBucket();
    const folderCount = byFolder[folderId];
    folderCount.all += 1;
    if (isRead) folderCount.read += 1;
    else folderCount.unread += 1;
    if (isStarred) folderCount.starred += 1;
  }

  const readLater = byFeed[READ_LATER_FEED_ID] || emptyBucket();

  return {
    all: articles.length,
    unread,
    starred,
    read,
    byFeed,
    byFolder,
    readLater,
    laterByFolder,
  };
}

/** 将订阅源按分组整理；指向已删除分组的订阅归入未分组。虚拟的稍后阅读源不进入订阅树。 */
export function groupFeeds(feeds = [], folders = []) {
  const sortedFolders = [...folders].sort(
    (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'),
  );
  const validFolderIds = new Set(sortedFolders.map((folder) => folder.id));
  const sortedFeeds = [...feeds]
    .filter((feed) => feed?.id !== READ_LATER_FEED_ID && !feed?.builtin)
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN'));

  return {
    folders: sortedFolders.map((folder) => ({
      ...folder,
      feeds: sortedFeeds.filter((feed) => feed.folderId === folder.id),
    })),
    uncategorized: sortedFeeds.filter((feed) => !feed.folderId || !validFolderIds.has(feed.folderId)),
  };
}

function articleSearchText(article, feedMap) {
  const feedTitle =
    feedMap.get(article.feedId)?.title ||
    (article.feedId === READ_LATER_FEED_ID ? READ_LATER_TITLE : '');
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
 * @param {'all'|'unread'|'starred'|'read'|'read_later'} [options.view]
 * @param {string|null} [options.feedId]
 * @param {string|null} [options.folderId]
 * @param {string|null} [options.laterFolderId] 仅稍后阅读视图中按分组筛选
 * @param {Array} [options.feeds]
 * @param {Array} [options.folders] 传入时，指向已删除分组的订阅归入“未分组”
 * @param {string} [options.query]
 * @param {'newest'|'oldest'} [options.sort]
 */
export function filterArticles(articles = [], options = {}) {
  const {
    view = 'all',
    feedId = null,
    folderId = null,
    laterFolderId = null,
    feeds = [],
    folders = null,
    query = '',
    sort = 'newest',
  } = options;
  const feedMap = new Map(feeds.map((feed) => [feed.id, feed]));

  let allowedFeedIds = null;
  if (folderId) {
    const validFolderIds = folders ? new Set(folders.map((folder) => folder.id)) : null;
    allowedFeedIds = new Set(
      feeds
        .filter((feed) => {
          if (feed?.id === READ_LATER_FEED_ID || feed?.builtin) return false;
          if (!feed.folderId) return folderId === UNCATEGORIZED_ID;
          if (validFolderIds && !validFolderIds.has(feed.folderId)) return folderId === UNCATEGORIZED_ID;
          return feed.folderId === folderId;
        })
        .map((feed) => feed.id),
    );
  }

  const filtered = articles.filter((article) => {
    if (view === 'read_later' && article.feedId !== READ_LATER_FEED_ID) return false;
    if (feedId && article.feedId !== feedId) return false;
    if (folderId) {
      // 普通分组视图：包含该分组的订阅文章 + 保存到该分组的稍后阅读文章
      const inFolder =
        article.feedId === READ_LATER_FEED_ID
          ? readLaterFolderId(article, folders) === folderId
          : Boolean(allowedFeedIds && allowedFeedIds.has(article.feedId));
      if (!inFolder) return false;
    }
    if (laterFolderId && readLaterFolderId(article, folders) !== laterFolderId) return false;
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
