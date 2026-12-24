/**
 * 拾光 RSS — IndexedDB 数据层
 *
 * 存储结构：
 *  - feeds    : 订阅源（id, url, title, siteUrl, folderId, lastFetchedAt, lastError, etag ...）
 *  - articles : 文章（id, feedId, title, link, contentHtml, contentText, read, starred ...）
 *  - folders  : 分组（id, name, order, createdAt）
 *  - meta     : 少量运行状态（lastRefreshAt / lastRefreshSummary）
 *
 * read / starred 使用 0 / 1 数字，便于建立 IndexedDB 索引（布尔值不能作为键）。
 */

import { DB_NAME, DB_VERSION, READ_LATER_FEED_ID, STORE } from './constants.js';

let dbPromise = null;

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败'));
  });
}

/** 打开（并按需创建）数据库。 */
export function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE.FEEDS)) {
        db.createObjectStore(STORE.FEEDS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE.FOLDERS)) {
        db.createObjectStore(STORE.FOLDERS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE.META)) {
        db.createObjectStore(STORE.META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE.ARTICLES)) {
        const articles = db.createObjectStore(STORE.ARTICLES, { keyPath: 'id' });
        articles.createIndex('feedId', 'feedId', { unique: false });
        articles.createIndex('publishedAt', 'publishedAt', { unique: false });
        articles.createIndex('read', 'read', { unique: false });
        articles.createIndex('starred', 'starred', { unique: false });
        articles.createIndex('feedId_read', ['feedId', 'read'], { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('无法打开本地数据库'));
    request.onblocked = () => reject(new Error('数据库被其他页面占用，请关闭其他拾光 RSS 页面后重试'));
  });
  return dbPromise;
}

/** 关闭数据库连接（测试与重置时使用）。 */
export async function closeDatabase() {
  const pending = dbPromise;
  dbPromise = null;
  if (!pending) return;
  try {
    const db = await pending;
    db.close();
  } catch {
    // 打开失败时无需处理
  }
}

/** 删除整个数据库，仅供测试与“清空数据”使用。 */
export async function resetDatabase() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('删除数据库失败'));
    request.onblocked = () => resolve();
  });
}

async function runTransaction(storeNames, mode, executor) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(storeNames, mode);
    } catch (error) {
      reject(error);
      return;
    }
    let result;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error || new Error('数据库事务失败'));
    };
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error || new Error('数据库事务已中止'));
    try {
      result = executor(tx);
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // 忽略中止异常
      }
      fail(error);
    }
  });
}

/* ------------------------------------------------------------------ */
/* 订阅源                                                              */
/* ------------------------------------------------------------------ */

export async function getFeeds() {
  const db = await openDatabase();
  const feeds = await requestToPromise(db.transaction(STORE.FEEDS).objectStore(STORE.FEEDS).getAll());
  return feeds.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

export async function getFeed(id) {
  if (!id) return null;
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.FEEDS).objectStore(STORE.FEEDS).get(id));
}

export async function saveFeed(feed) {
  if (!feed?.id) throw new Error('订阅源缺少 id');
  const db = await openDatabase();
  const tx = db.transaction(STORE.FEEDS, 'readwrite');
  tx.objectStore(STORE.FEEDS).put(feed);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('保存订阅源失败'));
    tx.onabort = () => reject(tx.error || new Error('保存订阅源已中止'));
  });
  return feed;
}

export async function saveFeeds(feeds = []) {
  if (!feeds.length) return 0;
  const db = await openDatabase();
  const tx = db.transaction(STORE.FEEDS, 'readwrite');
  const store = tx.objectStore(STORE.FEEDS);
  for (const feed of feeds) store.put(feed);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('批量保存订阅源失败'));
    tx.onabort = () => reject(tx.error || new Error('批量保存订阅源已中止'));
  });
  return feeds.length;
}

export async function updateFeed(id, patch = {}) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.FEEDS, 'readwrite');
    const store = tx.objectStore(STORE.FEEDS);
    let updated = null;
    const request = store.get(id);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const current = request.result;
      if (!current) {
        reject(new Error('订阅源不存在'));
        return;
      }
      updated = { ...current, ...patch, id: current.id };
      store.put(updated);
    };
    tx.oncomplete = () => resolve(updated);
    tx.onerror = () => reject(tx.error || new Error('更新订阅源失败'));
    tx.onabort = () => reject(tx.error || new Error('更新订阅源已中止'));
  });
}

/**
 * 删除订阅源及其全部文章。
 * @returns {Promise<{deletedArticles:number}>}
 */
export async function deleteFeed(feedId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE.FEEDS, STORE.ARTICLES], 'readwrite');
    const feeds = tx.objectStore(STORE.FEEDS);
    const articles = tx.objectStore(STORE.ARTICLES);
    let deletedArticles = 0;
    feeds.delete(feedId);
    const request = articles.index('feedId').getAllKeys(feedId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const keys = request.result || [];
      for (const key of keys) {
        articles.delete(key);
        deletedArticles += 1;
      }
    };
    tx.oncomplete = () => resolve({ deletedArticles });
    tx.onerror = () => reject(tx.error || new Error('删除订阅源失败'));
    tx.onabort = () => reject(tx.error || new Error('删除订阅源已中止'));
  });
}

/* ------------------------------------------------------------------ */
/* 分组                                                                */
/* ------------------------------------------------------------------ */

export async function getFolders() {
  const db = await openDatabase();
  const folders = await requestToPromise(db.transaction(STORE.FOLDERS).objectStore(STORE.FOLDERS).getAll());
  return folders.sort(
    (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'),
  );
}

export async function getFolder(id) {
  if (!id) return null;
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.FOLDERS).objectStore(STORE.FOLDERS).get(id));
}

export async function saveFolder(folder) {
  if (!folder?.id) throw new Error('分组缺少 id');
  const db = await openDatabase();
  const tx = db.transaction(STORE.FOLDERS, 'readwrite');
  tx.objectStore(STORE.FOLDERS).put(folder);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('保存分组失败'));
    tx.onabort = () => reject(tx.error || new Error('保存分组已中止'));
  });
  return folder;
}

export async function updateFolder(id, patch = {}) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.FOLDERS, 'readwrite');
    const store = tx.objectStore(STORE.FOLDERS);
    let updated = null;
    const request = store.get(id);
    request.onsuccess = () => {
      const current = request.result;
      if (!current) {
        reject(new Error('分组不存在'));
        return;
      }
      updated = { ...current, ...patch, id: current.id };
      store.put(updated);
    };
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => resolve(updated);
    tx.onerror = () => reject(tx.error || new Error('更新分组失败'));
    tx.onabort = () => reject(tx.error || new Error('更新分组已中止'));
  });
}

/** 删除分组；其中的订阅源会移入“未分组”，不会被删除。 */
export async function deleteFolder(folderId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE.FEEDS, STORE.FOLDERS, STORE.ARTICLES], 'readwrite');
    const feeds = tx.objectStore(STORE.FEEDS);
    const folders = tx.objectStore(STORE.FOLDERS);
    const articles = tx.objectStore(STORE.ARTICLES);
    let movedFeeds = 0;
    let movedLater = 0;
    const now = Date.now();
    const request = feeds.getAll();
    request.onsuccess = () => {
      for (const feed of request.result || []) {
        if (feed.folderId === folderId) {
          feeds.put({ ...feed, folderId: null, updatedAt: now });
          movedFeeds += 1;
        }
      }
    };
    request.onerror = () => reject(request.error);
    // 稍后阅读里保存到该分组的文章移入“未分组”，文章本身保留
    const articleRequest = articles.getAll();
    articleRequest.onsuccess = () => {
      for (const article of articleRequest.result || []) {
        if (article.feedId === READ_LATER_FEED_ID && article.savedFolderId === folderId) {
          articles.put({ ...article, savedFolderId: null });
          movedLater += 1;
        }
      }
    };
    articleRequest.onerror = () => reject(articleRequest.error);
    folders.delete(folderId);
    tx.oncomplete = () => resolve({ movedFeeds, movedLater });
    tx.onerror = () => reject(tx.error || new Error('删除分组失败'));
    tx.onabort = () => reject(tx.error || new Error('删除分组已中止'));
  });
}

/* ------------------------------------------------------------------ */
/* 文章                                                                */
/* ------------------------------------------------------------------ */

export async function getAllArticles() {
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.ARTICLES).objectStore(STORE.ARTICLES).getAll());
}

export async function getArticle(id) {
  if (!id) return null;
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.ARTICLES).objectStore(STORE.ARTICLES).get(id));
}

export async function getArticlesByFeed(feedId) {
  if (!feedId) return [];
  const db = await openDatabase();
  return requestToPromise(
    db.transaction(STORE.ARTICLES).objectStore(STORE.ARTICLES).index('feedId').getAll(feedId),
  );
}

export async function getArticlesByIds(ids = []) {
  if (!ids.length) return [];
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.ARTICLES);
    const store = tx.objectStore(STORE.ARTICLES);
    const map = new Map();
    for (const id of ids) {
      const request = store.get(id);
      request.onsuccess = () => map.set(id, request.result || null);
    }
    tx.oncomplete = () => resolve(ids.map((id) => map.get(id)).filter(Boolean));
    tx.onerror = () => reject(tx.error || new Error('读取文章失败'));
    tx.onabort = () => reject(tx.error || new Error('读取文章已中止'));
  });
}

export async function putArticle(article) {
  if (!article?.id) throw new Error('文章缺少 id');
  const db = await openDatabase();
  const tx = db.transaction(STORE.ARTICLES, 'readwrite');
  tx.objectStore(STORE.ARTICLES).put(article);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('保存文章失败'));
    tx.onabort = () => reject(tx.error || new Error('保存文章已中止'));
  });
  return article;
}

export async function putArticles(articles = []) {
  if (!articles.length) return 0;
  const db = await openDatabase();
  const tx = db.transaction(STORE.ARTICLES, 'readwrite');
  const store = tx.objectStore(STORE.ARTICLES);
  for (const article of articles) store.put(article);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('批量保存文章失败'));
    tx.onabort = () => reject(tx.error || new Error('批量保存文章已中止'));
  });
  return articles.length;
}

/** 原子地保存订阅源与文章（添加订阅 / 刷新时使用）。 */
export async function saveFeedWithArticles(feed, articles = []) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE.FEEDS, STORE.ARTICLES], 'readwrite');
    const feedStore = tx.objectStore(STORE.FEEDS);
    const articleStore = tx.objectStore(STORE.ARTICLES);
    feedStore.put(feed);
    for (const article of articles) articleStore.put(article);
    tx.oncomplete = () => resolve({ feed, articles: articles.length });
    tx.onerror = () => reject(tx.error || new Error('保存订阅与文章失败'));
    tx.onabort = () => reject(tx.error || new Error('保存订阅与文章已中止'));
  });
}

export async function updateArticle(id, patch = {}) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.ARTICLES, 'readwrite');
    const store = tx.objectStore(STORE.ARTICLES);
    let updated = null;
    const request = store.get(id);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const current = request.result;
      if (!current) {
        reject(new Error('文章不存在'));
        return;
      }
      updated = { ...current, ...patch, id: current.id };
      store.put(updated);
    };
    tx.oncomplete = () => resolve(updated);
    tx.onerror = () => reject(tx.error || new Error('更新文章失败'));
    tx.onabort = () => reject(tx.error || new Error('更新文章已中止'));
  });
}

/** 批量更新文章（标记已读、收藏等），返回实际更新的数量。 */
export async function bulkUpdateArticles(ids = [], patch = {}) {
  const uniqueIds = [...new Set(ids)];
  if (!uniqueIds.length) return 0;
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.ARTICLES, 'readwrite');
    const store = tx.objectStore(STORE.ARTICLES);
    let updated = 0;
    for (const id of uniqueIds) {
      const request = store.get(id);
      request.onsuccess = () => {
        const current = request.result;
        if (!current) return;
        store.put({ ...current, ...patch, id: current.id });
        updated += 1;
      };
    }
    tx.oncomplete = () => resolve(updated);
    tx.onerror = () => reject(tx.error || new Error('批量更新文章失败'));
    tx.onabort = () => reject(tx.error || new Error('批量更新文章已中止'));
  });
}

export async function deleteArticles(ids = []) {
  const uniqueIds = [...new Set(ids)];
  if (!uniqueIds.length) return 0;
  const db = await openDatabase();
  const tx = db.transaction(STORE.ARTICLES, 'readwrite');
  const store = tx.objectStore(STORE.ARTICLES);
  for (const id of uniqueIds) store.delete(id);
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('删除文章失败'));
    tx.onabort = () => reject(tx.error || new Error('删除文章已中止'));
  });
  return uniqueIds.length;
}

export async function deleteArticlesByFeed(feedId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE.ARTICLES, 'readwrite');
    const store = tx.objectStore(STORE.ARTICLES);
    let deleted = 0;
    const request = store.index('feedId').getAllKeys(feedId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      for (const key of request.result || []) {
        store.delete(key);
        deleted += 1;
      }
    };
    tx.oncomplete = () => resolve(deleted);
    tx.onerror = () => reject(tx.error || new Error('删除文章失败'));
    tx.onabort = () => reject(tx.error || new Error('删除文章已中止'));
  });
}

export async function getUnreadCount() {
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.ARTICLES).objectStore(STORE.ARTICLES).index('read').count(0));
}

export async function getStarredCount() {
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.ARTICLES).objectStore(STORE.ARTICLES).index('starred').count(1));
}

export async function getArticleCount() {
  const db = await openDatabase();
  return requestToPromise(db.transaction(STORE.ARTICLES).objectStore(STORE.ARTICLES).count());
}

/* ------------------------------------------------------------------ */
/* 运行状态与清空                                                      */
/* ------------------------------------------------------------------ */

export async function getMeta(key) {
  const db = await openDatabase();
  const row = await requestToPromise(db.transaction(STORE.META).objectStore(STORE.META).get(key));
  return row ? row.value : undefined;
}

export async function setMeta(key, value) {
  const db = await openDatabase();
  const tx = db.transaction(STORE.META, 'readwrite');
  tx.objectStore(STORE.META).put({ key, value });
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('保存状态失败'));
    tx.onabort = () => reject(tx.error || new Error('保存状态已中止'));
  });
  return value;
}

export async function getAllMeta() {
  const db = await openDatabase();
  const rows = await requestToPromise(db.transaction(STORE.META).objectStore(STORE.META).getAll());
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

/** 清空订阅、文章、分组与状态（保留设置）。 */
export async function clearAllData() {
  const stores = [STORE.FEEDS, STORE.ARTICLES, STORE.FOLDERS, STORE.META];
  const db = await openDatabase();
  const tx = db.transaction(stores, 'readwrite');
  for (const name of stores) tx.objectStore(name).clear();
  await new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('清空数据失败'));
    tx.onabort = () => reject(tx.error || new Error('清空数据已中止'));
  });
}
