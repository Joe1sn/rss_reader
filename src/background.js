/**
 * 拾光 RSS — 后台 Service Worker
 *
 * 职责：
 *  - 抓取 / 解析 RSS、Atom、RDF、JSON Feed，写入 IndexedDB
 *  - 定时刷新（chrome.alarms）、手动刷新、添加订阅、OPML 导入导出
 *  - 未读角标、系统通知、右键菜单、快捷键
 *  - 通过消息协议响应阅读器与 popup
 *
 * 所有对页面的响应统一为 { ok: true, data } 或 { ok: false, error }。
 */

import {
  ALARM_NAME,
  APP_NAME,
  CONTEXT_MENU_ID,
  EVENT,
  FETCH_TIMEOUT_MS,
  FULLTEXT_MAX_HTML,
  MAX_ITEMS_PER_FETCH,
  MSG,
  NOTIFICATION_ID,
  READ_LATER_FEED_ID,
  READ_LATER_TITLE,
  UNCATEGORIZED_ID,
} from './core/constants.js';
import {
  deleteArticles,
  getAllArticles,
  getArticle,
  getArticlesByFeed,
  getFeed,
  getFeeds,
  getFolders,
  getMeta,
  getUnreadCount,
  putArticle,
  saveFeed,
  saveFeedWithArticles,
  saveFolder,
  setMeta,
} from './core/db.js';
import { parseFeed, discoverFeedsFromHtml, looksLikeFeed, looksLikeHtml } from './core/feed-parser.js';
import { buildOpml, parseOpml } from './core/opml.js';
import { getSettings } from './core/settings.js';
import {
  escapeHtml,
  estimateReadingTime,
  getHostname,
  isHttpUrl,
  isSameUrl,
  makeArticleId,
  mapWithConcurrency,
  normalizeUrl,
  normalizeWhitespace,
  stripHtml,
  truncate,
  uid,
} from './core/utils.js';

const ACCEPT_FEED =
  'application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.85, application/feed+json;q=0.8, application/json;q=0.7, text/html;q=0.5, */*;q=0.1';

const PROBE_CACHE_TTL = 90 * 1000;
const PROBE_CACHE_LIMIT = 40;
const COMMON_FEED_PATHS = ['/feed', '/rss.xml', '/atom.xml', '/feed.xml'];
const CONCURRENCY = 4;

/** @type {Map<string, Promise<any>>} 正在刷新的单个订阅 */
const feedLocks = new Map();
/** @type {Promise<any> | null} 正在进行的全量刷新 */
let refreshAllPromise = null;
/** @type {Map<string, {at:number, resolved:any}>} 探测缓存，避免“探测后订阅”重复抓取 */
const probeCache = new Map();
let refreshing = false;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function pruneProbeCache() {
  const now = Date.now();
  for (const [key, value] of probeCache) {
    if (now - value.at > PROBE_CACHE_TTL) probeCache.delete(key);
  }
  while (probeCache.size > PROBE_CACHE_LIMIT) {
    const oldest = probeCache.keys().next().value;
    probeCache.delete(oldest);
  }
}

function cacheResolved(url, resolved) {
  const key = normalizeUrl(url);
  if (!key) return;
  probeCache.set(key, { at: Date.now(), resolved });
  if (resolved.finalUrl && resolved.finalUrl !== key) {
    probeCache.set(resolved.finalUrl, { at: Date.now(), resolved });
  }
  pruneProbeCache();
}

function getCachedResolved(url) {
  const key = normalizeUrl(url);
  if (!key) return null;
  const hit = probeCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > PROBE_CACHE_TTL) {
    probeCache.delete(key);
    return null;
  }
  return hit.resolved;
}

async function broadcast(message) {
  try {
    await chrome.runtime.sendMessage(message);
  } catch {
    // 没有打开的扩展页面时接收端不存在，属于正常情况
  }
}

async function setRefreshing(value) {
  if (refreshing === value) return;
  refreshing = value;
  await broadcast({ type: EVENT.REFRESH_STATE, payload: { refreshing } });
}

function createHttpError(response) {
  const status = Number(response?.status) || 0;
  if (status === 404) return new Error('订阅源不存在（HTTP 404）');
  if (status === 401 || status === 403) return new Error(`订阅源拒绝访问（HTTP ${status}）`);
  if (status === 429) return new Error('请求过于频繁（HTTP 429），请稍后再试');
  if (status >= 500) return new Error(`订阅源服务器出错（HTTP ${status}）`);
  return new Error(`订阅源返回异常状态（HTTP ${status}）`);
}

/**
 * 带超时与统一错误信息的 fetch。
 * @param {string} url
 * @param {RequestInit} [options]
 * @param {number} [timeoutMs]
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('请求超时，请检查网络或稍后重试');
    }
    throw new Error('网络连接失败，请检查网络或订阅源地址');
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* 订阅源抓取与解析                                                    */
/* ------------------------------------------------------------------ */

function normalizeParsedFeed(parsed, finalUrl) {
  const feed = parsed?.feed || {};
  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  return {
    feed: {
      title: normalizeWhitespace(feed.title || '') || getHostname(finalUrl) || '未命名订阅',
      siteUrl: isHttpUrl(feed.siteUrl) ? normalizeUrl(feed.siteUrl) : '',
      description: normalizeWhitespace(feed.description || ''),
      icon: isHttpUrl(feed.icon) ? feed.icon : '',
      language: feed.language || '',
    },
    items: items.slice(0, MAX_ITEMS_PER_FETCH),
  };
}

/**
 * 抓取并解析订阅源；支持 304 条件请求。
 * @returns {Promise<{notModified:boolean, parsed?:any, finalUrl:string, etag:string, lastModified:string}>}
 */
async function fetchAndParseFeed(url, { etag = '', lastModified = '', timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const headers = { Accept: ACCEPT_FEED };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;

  const response = await fetchWithTimeout(url, { headers, cache: 'no-store', redirect: 'follow', credentials: 'omit' }, timeoutMs);
  if (response.status === 304) {
    return {
      notModified: true,
      finalUrl: normalizeUrl(response.url || url) || url,
      etag: response.headers.get('etag') || etag,
      lastModified: response.headers.get('last-modified') || lastModified,
    };
  }
  if (!response.ok) throw createHttpError(response);

  const finalUrl = normalizeUrl(response.url || url) || url;
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  if (!text.trim()) throw new Error('订阅源返回了空内容');
  if (text.length > 8 * 1024 * 1024) throw new Error('订阅源内容过大，已停止解析');

  const parsed = normalizeParsedFeed(parseFeed(text, { url: finalUrl, contentType }), finalUrl);
  return {
    notModified: false,
    parsed,
    finalUrl,
    etag: response.headers.get('etag') || '',
    lastModified: response.headers.get('last-modified') || '',
  };
}

function previewFromResolved(resolved) {
  const { parsed, finalUrl } = resolved;
  return {
    kind: 'feed',
    feed: {
      url: finalUrl,
      title: parsed.feed.title,
      siteUrl: parsed.feed.siteUrl,
      description: parsed.feed.description,
      icon: parsed.feed.icon,
    },
    items: parsed.items.slice(0, 5).map((item) => ({
      title: item.title || '无标题',
      link: item.link || '',
      publishedAt: item.publishedAt || 0,
      summary: item.summary || '',
    })),
    itemCount: parsed.items.length,
  };
}

async function discoverCommonPaths(baseUrl) {
  let origin;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return [];
  }
  const results = await mapWithConcurrency(COMMON_FEED_PATHS, 2, async (feedPath) => {
    const candidateUrl = `${origin}${feedPath}`;
    try {
      const response = await fetchWithTimeout(
        candidateUrl,
        { headers: { Accept: ACCEPT_FEED }, cache: 'no-store', redirect: 'follow', credentials: 'omit' },
        6000,
      );
      if (!response.ok) return null;
      const contentType = response.headers.get('content-type') || '';
      const text = await response.text();
      if (!looksLikeFeed(text, contentType)) return null;
      const finalUrl = normalizeUrl(response.url || candidateUrl) || candidateUrl;
      return {
        url: finalUrl,
        title: `${getHostname(baseUrl)} · RSS`,
        type: /atom/i.test(contentType) ? 'atom' : 'rss',
      };
    } catch {
      return null;
    }
  });
  const seen = new Set();
  return results.filter((item) => {
    if (!item || seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
}

/**
 * 探测一个 URL：返回订阅源解析结果，或 HTML 中的候选订阅源。
 * 自动处理“网站首页 -> 唯一订阅源”的跟随。
 */
async function resolveFeed(rawUrl, { depth = 0 } = {}) {
  const url = normalizeUrl(rawUrl);
  if (!url) throw new Error('请输入有效的网址，例如 https://example.com/feed');

  const cached = getCachedResolved(url);
  if (cached) return cached;

  const response = await fetchWithTimeout(
    url,
    { headers: { Accept: ACCEPT_FEED }, cache: 'no-store', redirect: 'follow', credentials: 'omit' },
    depth === 0 ? FETCH_TIMEOUT_MS : 12000,
  );
  if (!response.ok) throw createHttpError(response);

  const finalUrl = normalizeUrl(response.url || url) || url;
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  if (!text.trim()) throw new Error('这个地址返回了空内容');

  if (looksLikeFeed(text, contentType)) {
    const parsed = normalizeParsedFeed(parseFeed(text, { url: finalUrl, contentType }), finalUrl);
    const resolved = {
      kind: 'feed',
      parsed,
      finalUrl,
      etag: response.headers.get('etag') || '',
      lastModified: response.headers.get('last-modified') || '',
    };
    cacheResolved(url, resolved);
    cacheResolved(finalUrl, resolved);
    return resolved;
  }

  const isHtml =
    looksLikeHtml(text, contentType) || /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(text.slice(0, 4000));

  if (isHtml) {
    let candidates = discoverFeedsFromHtml(text, finalUrl)
      .map((candidate) => ({
        url: normalizeUrl(candidate.url, finalUrl),
        title: normalizeWhitespace(candidate.title || '') || getHostname(finalUrl) || 'RSS 订阅',
        type: candidate.type || 'rss',
      }))
      .filter((candidate) => isHttpUrl(candidate.url));

    const seen = new Set();
    candidates = candidates.filter((candidate) => {
      if (seen.has(candidate.url)) return false;
      seen.add(candidate.url);
      return true;
    });

    if (!candidates.length && depth === 0) {
      candidates = await discoverCommonPaths(finalUrl);
    }

    if (!candidates.length) {
      throw new Error('这个页面里没有找到 RSS 订阅源，请尝试直接粘贴 RSS / Atom 地址');
    }

    // 唯一候选：自动跟随探测，让“输入网站首页”也能一步完成。
    if (candidates.length === 1 && depth < 2) {
      try {
        const followed = await resolveFeed(candidates[0].url, { depth: depth + 1 });
        if (followed.kind === 'feed') return followed;
      } catch {
        // 跟随失败则退回候选列表，让用户手动选择 / 重试
      }
    }

    return { kind: 'candidates', candidates };
  }

  // 既不像 HTML 也不像订阅源：尝试解析以得到具体错误信息
  const parsed = normalizeParsedFeed(parseFeed(text, { url: finalUrl, contentType }), finalUrl);
  const resolved = {
    kind: 'feed',
    parsed,
    finalUrl,
    etag: response.headers.get('etag') || '',
    lastModified: response.headers.get('last-modified') || '',
  };
  cacheResolved(url, resolved);
  cacheResolved(finalUrl, resolved);
  return resolved;
}

async function probeFeed({ url } = {}) {
  const resolved = await resolveFeed(url);
  if (resolved.kind === 'candidates') {
    return { kind: 'candidates', candidates: resolved.candidates };
  }
  return previewFromResolved(resolved);
}

/* ------------------------------------------------------------------ */
/* 文章构建与写入                                                      */
/* ------------------------------------------------------------------ */

function buildArticles(feedId, items, now, existingMap, feedTitle) {
  const seen = new Set();
  const articles = [];
  const newArticles = [];
  let added = 0;
  let updated = 0;

  for (const item of items.slice(0, MAX_ITEMS_PER_FETCH)) {
    const publishedAt =
      Number.isFinite(Number(item.publishedAt)) && Number(item.publishedAt) > 0 ? Number(item.publishedAt) : now;
    const guid = String(item.guid || item.link || `${item.title || ''}|${publishedAt}`).trim();
    const id = makeArticleId(feedId, { guid, link: item.link, title: item.title, publishedAt });
    if (seen.has(id)) continue;
    seen.add(id);

    const existing = existingMap.get(id) || null;
    const summaryText = normalizeWhitespace(item.summary || existing?.summary || '');
    const contentHtml =
      item.contentHtml ||
      existing?.contentHtml ||
      (summaryText ? `<p>${escapeHtml(summaryText)}</p>` : '');
    const contentText = String(item.contentText || stripHtml(contentHtml) || '').slice(0, 40000);
    const title = normalizeWhitespace(item.title || existing?.title || '') || '无标题';
    const link = isHttpUrl(item.link) ? normalizeUrl(item.link) : existing?.link || '';
    const author = normalizeWhitespace(item.author || existing?.author || '');
    const image = isHttpUrl(item.image) ? item.image : existing?.image || '';
    const categories = Array.isArray(item.categories) ? item.categories.filter(Boolean).map(String) : existing?.categories || [];

    const article = {
      id,
      feedId,
      guid,
      title,
      link,
      author,
      summary: truncate(summaryText || normalizeWhitespace(contentText), 300),
      contentHtml,
      contentText,
      publishedAt,
      fetchedAt: existing?.fetchedAt || now,
      image,
      categories,
      readingTime: estimateReadingTime(contentText),
      read: existing?.read ?? 0,
      starred: existing?.starred ?? 0,
      readAt: existing?.readAt ?? 0,
      fullContentHtml: existing?.fullContentHtml || '',
      fullContentText: existing?.fullContentText || '',
      fullContentTitle: existing?.fullContentTitle || '',
      fullContentByline: existing?.fullContentByline || '',
      fullContentFetchedAt: existing?.fullContentFetchedAt || 0,
      fullContentError: existing?.fullContentError || '',
    };

    if (existing) {
      updated += 1;
    } else {
      added += 1;
      newArticles.push({ id, title, feedId, feedTitle: feedTitle || '' });
    }
    articles.push(article);
  }

  return { articles, added, updated, newArticles };
}

/**
 * 添加订阅（不广播、不更新角标，供 addFeed / importOpml 复用）。
 * @returns {Promise<{feed?:object, added?:number, alreadyExists?:boolean, needsChoice?:boolean, candidates?:Array}>}
 */
async function addFeedInternal({ url, folderId = null, title = '' } = {}) {
  const normalized = normalizeUrl(url);
  if (!normalized) throw new Error('请输入有效的订阅源地址，例如 https://example.com/feed');

  const beforeFeeds = await getFeeds();
  const existingBefore = beforeFeeds.find((feed) => isSameUrl(feed.url, normalized));
  if (existingBefore) {
    return { feed: existingBefore, added: 0, alreadyExists: true };
  }

  let resolved = getCachedResolved(normalized);
  if (!resolved) resolved = await resolveFeed(normalized);

  if (resolved.kind === 'candidates') {
    if (resolved.candidates.length === 1) {
      return addFeedInternal({ url: resolved.candidates[0].url, folderId, title: title || resolved.candidates[0].title });
    }
    return { needsChoice: true, candidates: resolved.candidates };
  }

  const feedUrl = normalizeUrl(resolved.finalUrl || normalized) || normalized;
  const latestFeeds = await getFeeds();
  const duplicate = latestFeeds.find((feed) => isSameUrl(feed.url, feedUrl) || isSameUrl(feed.url, normalized));
  if (duplicate) {
    return { feed: duplicate, added: 0, alreadyExists: true };
  }

  let folder = null;
  if (folderId) {
    const folders = await getFolders();
    folder = folders.find((item) => item.id === folderId) || null;
  }

  const now = Date.now();
  const parsed = resolved.parsed;
  const feedId = uid('f');
  const feedTitle = normalizeWhitespace(title || '') || parsed.feed.title || getHostname(feedUrl) || '未命名订阅';
  const built = buildArticles(feedId, parsed.items, now, new Map(), feedTitle);

  const feed = {
    id: feedId,
    url: feedUrl,
    title: feedTitle,
    siteUrl: parsed.feed.siteUrl || '',
    description: parsed.feed.description || '',
    icon: parsed.feed.icon || '',
    folderId: folder?.id || null,
    createdAt: now,
    updatedAt: now,
    lastFetchedAt: now,
    lastError: '',
    etag: resolved.etag || '',
    lastModified: resolved.lastModified || '',
    itemCount: built.articles.length,
  };

  await saveFeedWithArticles(feed, built.articles);
  probeCache.delete(feedUrl);
  probeCache.delete(normalized);

  return { feed, added: built.added, updated: built.updated, alreadyExists: false };
}

async function addFeed(payload = {}) {
  const result = await addFeedInternal(payload);
  if (result.needsChoice || result.alreadyExists) return result;
  await syncBadge();
  await broadcast({ type: EVENT.DATA_CHANGED, payload: { reason: 'add', feedId: result.feed?.id } });
  return result;
}

/* ------------------------------------------------------------------ */
/* 刷新                                                                */
/* ------------------------------------------------------------------ */

/**
 * 刷新单个订阅；同一订阅并发调用会复用同一个 Promise。
 */
async function refreshFeedInternal(feedId, { notify = false } = {}) {
  if (feedLocks.has(feedId)) return feedLocks.get(feedId);

  const task = (async () => {
    const feed = await getFeed(feedId);
    if (!feed) {
      return { feedId, title: '', added: 0, updated: 0, failed: 0, error: '', cancelled: true, newArticles: [] };
    }
    const now = Date.now();
    try {
      const result = await fetchAndParseFeed(feed.url, { etag: feed.etag, lastModified: feed.lastModified });
      const current = await getFeed(feedId);
      if (!current) {
        return { feedId, title: feed.title, added: 0, updated: 0, failed: 0, error: '', cancelled: true, newArticles: [] };
      }

      if (result.notModified) {
        const nextFeed = {
          ...current,
          lastFetchedAt: now,
          lastError: '',
          updatedAt: now,
          etag: result.etag || current.etag || '',
          lastModified: result.lastModified || current.lastModified || '',
        };
        await saveFeed(nextFeed);
        return { feedId, title: nextFeed.title, added: 0, updated: 0, failed: 0, error: '', feed: nextFeed, newArticles: [] };
      }

      const existing = await getArticlesByFeed(feedId);
      const existingMap = new Map(existing.map((article) => [article.id, article]));
      const built = buildArticles(feedId, result.parsed.items, now, existingMap, current.title);
      const nextFeed = {
        ...current,
        url: normalizeUrl(result.finalUrl) || current.url,
        title: current.title || result.parsed.feed.title || getHostname(current.url),
        siteUrl: current.siteUrl || result.parsed.feed.siteUrl || '',
        description: current.description || result.parsed.feed.description || '',
        icon: current.icon || result.parsed.feed.icon || '',
        lastFetchedAt: now,
        lastError: '',
        updatedAt: now,
        etag: result.etag || '',
        lastModified: result.lastModified || '',
        itemCount: existing.length + built.added,
      };

      // 抓取期间订阅可能被用户删除，写入前再次确认，避免“复活”。
      const stillThere = await getFeed(feedId);
      if (!stillThere) {
        return { feedId, title: feed.title, added: 0, updated: 0, failed: 0, error: '', cancelled: true, newArticles: [] };
      }

      if (built.articles.length) {
        await saveFeedWithArticles(nextFeed, built.articles);
      } else {
        await saveFeed(nextFeed);
      }

      return {
        feedId,
        title: nextFeed.title,
        added: built.added,
        updated: built.updated,
        failed: 0,
        error: '',
        feed: nextFeed,
        newArticles: built.newArticles,
      };
    } catch (error) {
      const message = error?.message || '刷新失败';
      const current = await getFeed(feedId);
      if (!current) {
        return { feedId, title: feed.title, added: 0, updated: 0, failed: 0, error: '', cancelled: true, newArticles: [] };
      }
      // 保留上一次成功时间，只记录错误信息
      await saveFeed({ ...current, lastError: message, updatedAt: now });
      return {
        feedId,
        title: current.title || feed.title,
        added: 0,
        updated: 0,
        failed: 1,
        error: message,
        feed: current,
        newArticles: [],
      };
    }
  })();

  feedLocks.set(feedId, task);
  try {
    return await task;
  } finally {
    feedLocks.delete(feedId);
  }
}

async function refreshFeed({ feedId } = {}) {
  if (!feedId) throw new Error('缺少订阅源 ID');
  const result = await refreshFeedInternal(feedId);
  if (result.cancelled) throw new Error('订阅源不存在或已被删除');
  await syncBadge();
  await broadcast({ type: EVENT.DATA_CHANGED, payload: { reason: 'refresh', summary: { added: result.added, updated: result.updated, failed: result.failed } } });
  return result;
}

async function refreshAll({ reason = 'manual' } = {}) {
  if (refreshAllPromise) return refreshAllPromise;

  refreshAllPromise = (async () => {
    const started = Date.now();
    await setRefreshing(true);
    try {
      const feeds = await getFeeds();
      const results = await mapWithConcurrency(feeds, CONCURRENCY, async (feed) => refreshFeedInternal(feed.id));
      const active = results.filter((result) => !result.cancelled);
      const newArticles = active.flatMap((result) => result.newArticles || []);
      const at = Date.now();
      const summary = {
        at,
        duration: at - started,
        added: active.reduce((sum, result) => sum + (result.added || 0), 0),
        updated: active.reduce((sum, result) => sum + (result.updated || 0), 0),
        failed: active.reduce((sum, result) => sum + (result.failed || 0), 0),
        feeds: active.map((result) => ({
          feedId: result.feedId,
          title: result.title,
          added: result.added || 0,
          updated: result.updated || 0,
          error: result.error || '',
        })),
      };

      await setMeta('lastRefreshAt', at);
      await setMeta('lastRefreshSummary', {
        at,
        added: summary.added,
        updated: summary.updated,
        failed: summary.failed,
        duration: summary.duration,
      });
      await syncBadge();

      const broadcastSummary = {
        at: summary.at,
        added: summary.added,
        updated: summary.updated,
        failed: summary.failed,
        duration: summary.duration,
      };
      await broadcast({ type: EVENT.DATA_CHANGED, payload: { reason: 'refresh', summary: broadcastSummary } });

      if (newArticles.length && reason !== 'manual') {
        await notifyNewArticles(newArticles);
      }

      return { ...summary, newArticles };
    } finally {
      await setRefreshing(false);
      refreshAllPromise = null;
    }
  })();

  return refreshAllPromise;
}

/* ------------------------------------------------------------------ */
/* OPML 导入导出                                                       */
/* ------------------------------------------------------------------ */

async function importOpml({ xml } = {}) {
  if (!xml || typeof xml !== 'string') throw new Error('请选择有效的 OPML 文件');
  const parsed = parseOpml(xml);
  const entries = Array.isArray(parsed.feeds) ? parsed.feeds : [];
  const folderNames = new Set(Array.isArray(parsed.folders) ? parsed.folders : []);
  for (const entry of entries) {
    if (entry?.folder) folderNames.add(entry.folder);
  }
  const now = Date.now();

  const existingFolders = await getFolders();
  const folderByName = new Map(existingFolders.map((folder) => [String(folder.name).trim().toLowerCase(), folder]));
  let nextOrder = existingFolders.reduce((max, folder) => Math.max(max, Number(folder.order) || 0), 0) + 1;
  let foldersCreated = 0;

  for (const rawName of folderNames) {
    const name = normalizeWhitespace(rawName || '');
    if (!name) continue;
    const key = name.toLowerCase();
    if (folderByName.has(key)) continue;
    const folder = { id: uid('folder'), name, order: nextOrder, createdAt: now };
    nextOrder += 1;
    await saveFolder(folder);
    folderByName.set(key, folder);
    foldersCreated += 1;
  }

  const existingFeeds = await getFeeds();
  const knownUrls = new Set(existingFeeds.map((feed) => normalizeUrl(feed.url)).filter(Boolean));
  const seen = new Set();
  const queue = [];

  for (const entry of entries) {
    const feedUrl = normalizeUrl(entry?.url);
    if (!feedUrl) {
      queue.push({ entry, invalid: true });
      continue;
    }
    if (seen.has(feedUrl)) {
      queue.push({ entry, feedUrl, duplicate: true });
      continue;
    }
    seen.add(feedUrl);
    if (knownUrls.has(feedUrl)) {
      queue.push({ entry, feedUrl, duplicate: true });
      continue;
    }
    queue.push({ entry, feedUrl });
  }

  let imported = 0;
  let skipped = 0;
  let failed = 0;
  const errors = [];

  await mapWithConcurrency(queue, 3, async ({ entry, feedUrl, invalid, duplicate }) => {
    if (invalid) {
      failed += 1;
      errors.push({ url: entry?.url || '', title: entry?.title || '', error: '订阅地址无效' });
      return;
    }
    if (duplicate) {
      skipped += 1;
      return;
    }
    const folderName = normalizeWhitespace(entry?.folder || '');
    const folder = folderName ? folderByName.get(folderName.toLowerCase()) : null;
    try {
      const result = await addFeedInternal({
        url: feedUrl,
        folderId: folder?.id || null,
        title: normalizeWhitespace(entry?.title || ''),
      });
      if (result.needsChoice) {
        failed += 1;
        errors.push({ url: feedUrl, title: entry?.title || '', error: '该地址包含多个订阅源，需要手动选择' });
        return;
      }
      if (result.alreadyExists) {
        skipped += 1;
        return;
      }
      imported += 1;
    } catch (error) {
      failed += 1;
      errors.push({ url: feedUrl, title: entry?.title || '', error: error?.message || '导入失败' });
    }
  });

  if (imported > 0) {
    await syncBadge();
    await broadcast({ type: EVENT.DATA_CHANGED, payload: { reason: 'import', summary: { imported, skipped, failed } } });
  }

  return { imported, skipped, failed, foldersCreated, errors };
}

async function exportOpml() {
  const [feeds, folders] = await Promise.all([getFeeds(), getFolders()]);
  const xml = buildOpml({ feeds, folders, title: `${APP_NAME} 订阅` });
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  return { xml, filename: `shiguang-rss-${stamp}.opml` };
}

/* ------------------------------------------------------------------ */
/* 角标、通知、定时器                                                  */
/* ------------------------------------------------------------------ */

async function syncBadge() {
  let unread = 0;
  try {
    unread = await getUnreadCount();
  } catch {
    unread = 0;
  }
  const text = unread > 99 ? '99+' : unread > 0 ? String(unread) : '';
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color: '#1f5c47' });
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      await chrome.action.setBadgeTextColor({ color: '#fff8ea' });
    }
    await chrome.action.setTitle({ title: unread > 0 ? `${APP_NAME} · ${unread} 篇未读` : APP_NAME });
  } catch {
    // 某些环境（如测试页面）可能没有 action API
  }
  return { unread };
}

async function notifyNewArticles(newArticles) {
  try {
    const settings = await getSettings();
    if (!settings.notifyNewArticles) return;
    const count = newArticles.length;
    if (!count) return;
    const preview = newArticles
      .slice(0, 2)
      .map((article) => `${article.feedTitle || '新文章'}：${article.title}`)
      .join('；');
    await chrome.notifications.create(NOTIFICATION_ID, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icons/icon128.png'),
      title: `${APP_NAME} · ${count} 篇新文章`,
      message: truncate(preview, 160),
      priority: 1,
      buttons: [{ title: '打开阅读器' }],
    });
  } catch (error) {
    console.warn('[拾光 RSS] 无法发送通知：', error?.message || error);
  }
}

async function ensureAlarm() {
  try {
    const settings = await getSettings();
    const interval = Number(settings.refreshInterval) || 0;
    await chrome.alarms.clear(ALARM_NAME);
    if (interval > 0) {
      await chrome.alarms.create(ALARM_NAME, { delayInMinutes: interval, periodInMinutes: interval });
    }
  } catch (error) {
    console.warn('[拾光 RSS] 设置定时刷新失败：', error?.message || error);
  }
}

async function maybeRefreshOnStartup() {
  try {
    const settings = await getSettings();
    const interval = Number(settings.refreshInterval) || 0;
    if (interval <= 0) return;
    const feeds = await getFeeds();
    if (!feeds.length) return;
    const last = Number(await getMeta('lastRefreshAt')) || 0;
    if (last && Date.now() - last < interval * 60 * 1000) return;
    await refreshAll({ reason: 'startup' });
  } catch (error) {
    console.warn('[拾光 RSS] 启动刷新失败：', error?.message || error);
  }
}

async function ensureContextMenu() {
  try {
    await new Promise((resolve) => {
      chrome.contextMenus.removeAll(() => resolve());
    });
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_ID,
        title: '用拾光 RSS 订阅此页',
        contexts: ['page'],
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
  } catch {
    // 忽略菜单创建失败
  }
}

async function openReader({ query = '' } = {}) {
  const raw = typeof query === 'string' ? query : '';
  const suffix = raw ? (raw.startsWith('?') ? raw : `?${raw}`) : '';
  const url = chrome.runtime.getURL(`reader.html${suffix}`);
  await chrome.tabs.create({ url });
  return { opened: true };
}

async function getRefreshState() {
  const [lastRefreshAt, lastSummary] = await Promise.all([
    getMeta('lastRefreshAt').catch(() => 0),
    getMeta('lastRefreshSummary').catch(() => null),
  ]);
  return {
    refreshing: refreshing || Boolean(refreshAllPromise),
    lastRefreshAt: Number(lastRefreshAt) || 0,
    lastSummary: lastSummary || null,
  };
}

/* ------------------------------------------------------------------ */
/* 稍后阅读                                                            */
/* ------------------------------------------------------------------ */

/** 从净化后的正文 HTML 中取第一张 http(s) 图片作为列表缩略图。 */
function firstImageFromHtml(html) {
  const match = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(String(html || ''));
  if (!match) return '';
  const raw = match[1].replace(/&amp;/g, '&').trim();
  return isHttpUrl(raw) ? raw : '';
}

function normalizeLaterFolderId(input, folders = []) {
  const raw = String(input || '').trim();
  if (!raw || raw === UNCATEGORIZED_ID) return null;
  return folders.some((folder) => folder.id === raw) ? raw : null;
}

/**
 * 把当前网页加入稍后阅读。
 * - 同一 URL 再次添加时视为“更新分组”，保留已读 / 收藏 / 已保存的正文。
 * - 仅写入 articles 表，不创建订阅源，因此不参与刷新 / 管理订阅 / OPML。
 */
async function addReadLater({ url, title = '', folderId = undefined } = {}) {
  const normalized = normalizeUrl(url);
  if (!normalized || !isHttpUrl(normalized)) {
    throw new Error('仅支持保存 http/https 网页，请切换到文章页面后重试');
  }

  const folders = await getFolders();
  const nextFolder = normalizeLaterFolderId(folderId, folders);
  const articles = await getAllArticles();
  const existing = articles.find(
    (article) => article?.feedId === READ_LATER_FEED_ID && isSameUrl(article.link || '', normalized),
  );
  const now = Date.now();
  const cleanTitle = normalizeWhitespace(title || '');
  const fallbackTitle = cleanTitle || getHostname(normalized) || READ_LATER_TITLE;

  if (existing) {
    const hasFolder = folderId !== undefined;
    const updated = {
      ...existing,
      title: cleanTitle || existing.title || fallbackTitle,
      link: normalized,
      savedFolderId: hasFolder ? nextFolder : existing.savedFolderId || null,
      fetchedAt: now,
    };
    await putArticle(updated);
    await syncBadge();
    await broadcast({
      type: EVENT.DATA_CHANGED,
      payload: {
        reason: 'readLater',
        action: 'updated',
        articleId: updated.id,
        folderId: updated.savedFolderId || UNCATEGORIZED_ID,
      },
    });
    return {
      article: updated,
      alreadyExists: true,
      updated: true,
      folderId: updated.savedFolderId || UNCATEGORIZED_ID,
    };
  }

  const id = makeArticleId(READ_LATER_FEED_ID, { guid: normalized, link: normalized, title: fallbackTitle, publishedAt: now });
  const hostname = getHostname(normalized) || '网页';
  const summary = `来自 ${hostname}`;
  const article = {
    id,
    feedId: READ_LATER_FEED_ID,
    guid: normalized,
    title: fallbackTitle,
    link: normalized,
    author: '',
    summary,
    contentHtml: '',
    contentText: '',
    publishedAt: now,
    fetchedAt: now,
    image: '',
    categories: [],
    readingTime: estimateReadingTime(summary),
    read: 0,
    starred: 0,
    readAt: 0,
    savedAt: now,
    savedFolderId: nextFolder,
    fullContentHtml: '',
    fullContentText: '',
    fullContentTitle: '',
    fullContentByline: '',
    fullContentFetchedAt: 0,
    fullContentError: '',
  };
  await putArticle(article);
  await syncBadge();
  await broadcast({
    type: EVENT.DATA_CHANGED,
    payload: {
      reason: 'readLater',
      action: 'added',
      articleId: article.id,
      folderId: nextFolder || UNCATEGORIZED_ID,
    },
  });
  return {
    article,
    alreadyExists: false,
    updated: false,
    folderId: nextFolder || UNCATEGORIZED_ID,
  };
}

/**
 * 保存稍后阅读页面的正文快照（由 popup 用 Readability 提取后传来）。
 * 正文写入 fullContent* 缓存；content* 保留为简短摘要，便于“查看摘要 / 查看全文”切换。
 */
async function enrichReadLater({
  articleId,
  title = '',
  contentHtml = '',
  contentText = '',
  excerpt = '',
  byline = '',
  fetchedAt = 0,
} = {}) {
  const id = String(articleId || '').trim();
  const article = id ? await getArticle(id) : null;
  if (!article || article.feedId !== READ_LATER_FEED_ID) {
    throw new Error('稍后阅读文章不存在或已被移除');
  }
  const safeHtml = String(contentHtml || '');
  if (!safeHtml.trim()) throw new Error('没有可保存的正文内容');
  const plainText = String(contentText || stripHtml(safeHtml) || '');
  const summaryText =
    normalizeWhitespace(excerpt || '') ||
    truncate(normalizeWhitespace(plainText), 220) ||
    article.summary ||
    '';
  const nextTitle = normalizeWhitespace(title || '') || article.title || READ_LATER_TITLE;
  const nextByline = normalizeWhitespace(byline || '') || article.author || '';
  const now = Date.now();

  const updated = {
    ...article,
    title: nextTitle,
    author: nextByline,
    summary: truncate(summaryText, 300),
    contentHtml: summaryText ? `<p>${escapeHtml(summaryText)}</p>` : article.contentHtml || '',
    contentText: summaryText,
    image: firstImageFromHtml(safeHtml) || article.image || '',
    readingTime: estimateReadingTime(plainText || summaryText),
    fetchedAt: now,
    fullContentHtml: safeHtml.slice(0, FULLTEXT_MAX_HTML),
    fullContentText: plainText.slice(0, 40000),
    fullContentTitle: nextTitle,
    fullContentByline: nextByline,
    fullContentFetchedAt: Number(fetchedAt) || now,
    fullContentError: '',
  };
  await putArticle(updated);
  await broadcast({
    type: EVENT.DATA_CHANGED,
    payload: { reason: 'readLater', action: 'enriched', articleId: updated.id },
  });
  return { article: updated };
}

/** 从稍后阅读中移除一篇文章（删除已保存正文，不影响原网页）。 */
async function removeReadLater({ articleId } = {}) {
  const id = String(articleId || '').trim();
  const article = id ? await getArticle(id) : null;
  if (!article || article.feedId !== READ_LATER_FEED_ID) {
    throw new Error('稍后阅读文章不存在或已被移除');
  }
  await deleteArticles([id]);
  await syncBadge();
  await broadcast({
    type: EVENT.DATA_CHANGED,
    payload: { reason: 'readLater', action: 'removed', articleId: id },
  });
  return { removed: true, articleId: id };
}

/* ------------------------------------------------------------------ */
/* 事件监听                                                            */
/* ------------------------------------------------------------------ */

const handlers = {
  [MSG.REFRESH_ALL]: (payload) => refreshAll({ reason: payload?.reason || 'manual' }),
  [MSG.REFRESH_FEED]: (payload) => refreshFeed(payload),
  [MSG.PROBE_FEED]: (payload) => probeFeed(payload),
  [MSG.ADD_FEED]: (payload) => addFeed(payload),
  [MSG.IMPORT_OPML]: (payload) => importOpml(payload),
  [MSG.EXPORT_OPML]: () => exportOpml(),
  [MSG.SYNC_BADGE]: () => syncBadge(),
  [MSG.GET_REFRESH_STATE]: () => getRefreshState(),
  [MSG.OPEN_READER]: (payload) => openReader(payload),
  [MSG.ADD_READ_LATER]: (payload) => addReadLater(payload),
  [MSG.ENRICH_READ_LATER]: (payload) => enrichReadLater(payload),
  [MSG.REMOVE_READ_LATER]: (payload) => removeReadLater(payload),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  if (sender?.id && sender.id !== chrome.runtime.id) return false;
  const handler = handlers[message.type];
  if (!handler) return false;

  Promise.resolve()
    .then(() => handler(message.payload || {}))
    .then((data) => {
      sendResponse({ ok: true, data });
    })
    .catch((error) => {
      const text = error?.message || String(error) || '操作失败，请稍后重试';
      sendResponse({ ok: false, error: text });
    });
  return true;
});

chrome.runtime.onInstalled.addListener((details) => {
  (async () => {
    await ensureContextMenu();
    await ensureAlarm();
    await syncBadge();
    if (details.reason === 'install') {
      try {
        await chrome.tabs.create({ url: chrome.runtime.getURL('reader.html?welcome=1') });
      } catch {
        // 忽略无法打开欢迎页的情况
      }
    }
  })().catch((error) => console.warn('[拾光 RSS] 初始化失败：', error?.message || error));
});

chrome.runtime.onStartup.addListener(() => {
  (async () => {
    await ensureAlarm();
    await syncBadge();
    await maybeRefreshOnStartup();
  })().catch((error) => console.warn('[拾光 RSS] 启动初始化失败：', error?.message || error));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name !== ALARM_NAME) return;
  refreshAll({ reason: 'alarm' }).catch((error) => {
    console.warn('[拾光 RSS] 定时刷新失败：', error?.message || error);
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes.settings) return;
  const before = changes.settings.oldValue?.refreshInterval;
  const after = changes.settings.newValue?.refreshInterval;
  if (before !== after) {
    ensureAlarm().catch(() => {});
  }
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info?.menuItemId !== CONTEXT_MENU_ID) return;
  const pageUrl = normalizeUrl(info.pageUrl || '');
  if (!pageUrl) return;
  openReader({ query: `?add=${encodeURIComponent(pageUrl)}` }).catch(() => {});
});

chrome.commands?.onCommand?.addListener((command) => {
  if (command === 'open-reader') {
    openReader().catch(() => {});
  }
});

chrome.notifications?.onClicked?.addListener((notificationId) => {
  if (notificationId !== NOTIFICATION_ID) return;
  chrome.notifications.clear(notificationId, () => {});
  openReader().catch(() => {});
});

chrome.notifications?.onButtonClicked?.addListener((notificationId) => {
  if (notificationId !== NOTIFICATION_ID) return;
  chrome.notifications.clear(notificationId, () => {});
  openReader().catch(() => {});
});

// 供测试 / 调试使用（不影响扩展运行）
export const __test__ = {
  refreshAll,
  refreshFeedInternal,
  addFeedInternal,
  resolveFeed,
  importOpml,
  exportOpml,
  syncBadge,
  getRefreshState,
  buildArticles,
  fetchAndParseFeed,
  addReadLater,
  enrichReadLater,
  removeReadLater,
};
