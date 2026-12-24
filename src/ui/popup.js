/**
 * 拾光 RSS — 弹窗页面
 *
 * 职责：未读概览、最近未读、手动刷新、快捷操作、主题切换。
 * 约定：
 *  - 所有动态文本一律通过 textContent / setAttribute 渲染，不拼接 HTML；
 *  - 图标来自 icons.js（静态、可信的 SVG 字符串）；
 *  - 后台未就绪时给出中文错误提示，不抛出未捕获异常；
 *  - 弹窗直接作为普通扩展页面打开时也能正常工作（拿不到 http(s) 当前页时给友好提示）。
 */

import {
  APP_VERSION,
  EVENT,
  MSG,
  READ_LATER_FEED_ID,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_LABEL,
} from '../core/constants.js';
import { getAllArticles, getFeeds, getFolders, getMeta } from '../core/db.js';
import { onBackgroundEvent, openReaderPage, sendToBackground } from '../core/messaging.js';
import { computeCounts, sortArticles, withReadLaterFeed } from '../core/selectors.js';
import { getSettings, onSettingsChanged, saveSettings } from '../core/settings.js';
import { fetchFullText } from '../core/fulltext.js';
import {
  colorForString,
  formatDateTime,
  formatRelativeTime,
  getHostname,
  isHttpUrl,
  normalizeUrl,
  normalizeWhitespace,
  sleep,
} from '../core/utils.js';
import { icon } from './icons.js';
import { applyTheme, watchSystemTheme } from './theme.js';

/** 最近未读最多展示的条数。 */
const MAX_RECENT = 5;
/** 主题循环顺序：默认 system，首次点击变为 dark（保证浅色系统下有可见变化）。 */
const THEME_CYCLE = ['system', 'dark', 'light'];
const THEME_META = {
  system: { icon: 'monitor', label: '跟随系统' },
  light: { icon: 'sun', label: '纸感浅色' },
  dark: { icon: 'moon', label: '夜读深色' },
};
const TOAST_DURATION = 4000;
const TOAST_DURATION_ERROR = 5200;
const RELATIVE_REFRESH_MS = 30000;
/** 刷新很快完成时也让旋转状态至少可见一小段时间，避免闪烁。 */
const MIN_REFRESH_SPIN_MS = 420;
/** 手动刷新结束后的一小段时间内，忽略后台 dataChanged 的重复提示。 */
const EVENT_TOAST_SUPPRESS_MS = 2500;

const state = {
  feeds: [],
  folders: [],
  articles: [],
  unread: 0,
  starred: 0,
  total: 0,
  recent: [],
  lastRefreshAt: 0,
  loading: true,
  loadError: '',
  theme: 'system',
  /** 来自后台 refreshState 事件 / GET_REFRESH_STATE 的刷新状态。 */
  refreshing: false,
  /** 本页面发起的 REFRESH_ALL 是否进行中。 */
  manualRefreshing: false,
  suppressEventToastUntil: 0,
  lastLoadAt: 0,
  themeSaveQueue: Promise.resolve(),
  toastTimer: null,
  relativeTimer: null,
  unsubs: [],
  /** 稍后阅读：当前标签页、目标分组与保存状态 */
  later: {
    loadingPage: true,
    pageKey: '',
    pageUrl: '',
    pageTitle: '',
    pageHost: '',
    pageError: '',
    folderId: UNCATEGORIZED_ID,
    userPicked: false,
    adding: false,
    enriching: false,
    savedArticleId: '',
    savedFolderId: null,
    savedHasFull: false,
  },
};

const dom = {};

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function normalizeTheme(value) {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

function nextThemePref(pref) {
  const index = THEME_CYCLE.indexOf(normalizeTheme(pref));
  return THEME_CYCLE[(index + 1) % THEME_CYCLE.length];
}

function isRefreshing() {
  return state.manualRefreshing || state.refreshing;
}

function safeColor(value) {
  const text = String(value || '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(text) ? text : '';
}

function cacheDom() {
  dom.root = document.getElementById('popup');
  dom.unreadCount = document.getElementById('unread-count');
  dom.feedCount = document.getElementById('feed-count');
  dom.refreshBtn = document.getElementById('refresh-btn');
  dom.refreshText = document.getElementById('refresh-text');
  dom.articleList = document.getElementById('article-list');
  dom.empty = document.getElementById('empty');
  dom.viewAllBtn = document.getElementById('view-all-btn');
  dom.openReaderBtn = document.getElementById('open-reader-btn');
  dom.addFeedBtn = document.getElementById('add-feed-btn');
  dom.manageBtn = document.getElementById('manage-btn');
  dom.subscribeTabBtn = document.getElementById('subscribe-tab-btn');
  dom.themeBtn = document.getElementById('theme-btn');
  dom.themeIcon = document.getElementById('theme-icon');
  dom.settingsBtn = document.getElementById('settings-btn');
  dom.lastRefresh = document.getElementById('last-refresh');
  dom.laterCard = document.getElementById('later-card');
  dom.laterPageTitle = document.getElementById('later-page-title');
  dom.laterPageHost = document.getElementById('later-page-host');
  dom.laterFolder = document.getElementById('later-folder');
  dom.laterAddBtn = document.getElementById('later-add-btn');
  dom.laterAddLabel = document.getElementById('later-add-label');
  dom.laterHint = document.getElementById('later-hint');
  dom.appVersion = document.getElementById('app-version');
  dom.toast = document.getElementById('toast');
  dom.toastIcon = document.getElementById('toast-icon');
  dom.toastText = document.getElementById('toast-text');
}

/** 把 HTML 中的 data-icon 占位替换为 icons.js 的静态图标。 */
function hydrateIcons() {
  for (const slot of document.querySelectorAll('[data-icon]')) {
    const name = slot.getAttribute('data-icon') || '';
    const size = Number(slot.getAttribute('data-icon-size')) || 16;
    slot.innerHTML = icon(name, { size, strokeWidth: 1.8 });
  }
}

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

function hideToast() {
  if (state.toastTimer) {
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
  }
  if (!dom.toast) return;
  dom.toast.hidden = true;
  dom.toast.className = 'toast';
  dom.toast.removeAttribute('data-kind');
  if (dom.toastText) dom.toastText.textContent = '';
  if (dom.toastIcon) dom.toastIcon.replaceChildren();
}

/**
 * 显示一条轻提示。
 * @param {string} message
 * @param {'success'|'error'|'info'} [type]
 */
function showToast(message, type = 'info') {
  if (!dom.toast) return;
  const text = String(message ?? '').trim();
  if (!text) return;
  const kind = type === 'success' || type === 'error' ? type : 'info';
  if (state.toastTimer) clearTimeout(state.toastTimer);
  dom.toast.className = `toast toast--${kind}`;
  dom.toast.dataset.kind = kind;
  if (dom.toastIcon) {
    const iconName = kind === 'success' ? 'circle-check' : kind === 'error' ? 'alert-circle' : 'sparkles';
    dom.toastIcon.innerHTML = icon(iconName, { size: 15, strokeWidth: 2 });
  }
  if (dom.toastText) dom.toastText.textContent = text;
  dom.toast.hidden = false;
  state.toastTimer = setTimeout(hideToast, kind === 'error' ? TOAST_DURATION_ERROR : TOAST_DURATION);
}

/* ------------------------------------------------------------------ */
/* 数据加载与渲染                                                      */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 稍后阅读：当前标签页 → 选择分组 → 保存并在后台补全正文                                */
/* ------------------------------------------------------------------ */

function normalizeLaterFolder(raw) {
  const value = String(raw || '').trim();
  if (!value || value === UNCATEGORIZED_ID) return UNCATEGORIZED_ID;
  return state.folders.some((folder) => folder.id === value) ? value : UNCATEGORIZED_ID;
}

function getLaterFolderName(folderId) {
  if (!folderId || folderId === UNCATEGORIZED_ID) return UNCATEGORIZED_LABEL;
  return state.folders.find((folder) => folder.id === folderId)?.name || UNCATEGORIZED_LABEL;
}

function findSavedLaterArticle() {
  const pageUrl = state.later.pageUrl;
  if (!pageUrl) return null;
  return (
    state.articles.find(
      (article) =>
        article?.feedId === READ_LATER_FEED_ID &&
        normalizeUrl(article.link || '') === pageUrl,
    ) || null
  );
}

/** 用已加载的数据同步当前页面的保存状态；resetFolder 为 true 时把分组选择重置为默认（未分组或已保存分组）。 */
function syncLaterSavedState({ resetFolder = false } = {}) {
  const saved = findSavedLaterArticle();
  const savedFolder = saved ? normalizeLaterFolder(saved.savedFolderId) : null;
  state.later.savedArticleId = saved?.id || '';
  state.later.savedFolderId = savedFolder;
  state.later.savedHasFull = Boolean(saved?.fullContentHtml);
  state.later.folderId = normalizeLaterFolder(state.later.folderId);
  if (resetFolder || !state.later.userPicked) {
    state.later.folderId = saved ? savedFolder : UNCATEGORIZED_ID;
  }
}

/** 读取当前活动标签页（仅 http/https）。直接以页面方式打开 popup 时给出友好提示。 */
async function refreshActivePage() {
  if (state.later.adding || state.later.enriching) return;
  let page;
  try {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
      page = { url: '', title: '', host: '', error: '当前环境无法读取标签页地址' };
    } else {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = Array.isArray(tabs) ? tabs[0] : null;
      const rawUrl =
        typeof tab?.url === 'string' && tab.url
          ? tab.url
          : typeof tab?.pendingUrl === 'string'
            ? tab.pendingUrl
            : '';
      if (!isHttpUrl(rawUrl)) {
        page = { url: '', title: '', host: '', error: '当前标签页不是可保存的网页（仅支持 http/https）' };
      } else {
        const normalized = normalizeUrl(rawUrl) || rawUrl;
        const host = getHostname(normalized);
        page = {
          url: normalized,
          title: normalizeWhitespace(tab?.title || '') || host || '当前页面',
          host,
          error: '',
        };
      }
    }
  } catch {
    page = { url: '', title: '', host: '', error: '无法读取当前标签页地址，请切换到文章页面后重试' };
  }

  const key = page.url || `error:${page.error}`;
  const changed = key !== state.later.pageKey;
  state.later.loadingPage = false;
  state.later.pageKey = key;
  state.later.pageUrl = page.url;
  state.later.pageTitle = page.title;
  state.later.pageHost = page.host;
  state.later.pageError = page.error;
  if (changed) {
    state.later.userPicked = false;
    state.later.folderId = UNCATEGORIZED_ID;
  }
  syncLaterSavedState({ resetFolder: changed || !state.later.userPicked });
  renderLaterCard();
}

function renderLaterCard() {
  if (!dom.laterCard) return;
  const later = state.later;
  const hasPage = Boolean(later.pageUrl);
  const folderId = normalizeLaterFolder(later.folderId);
  const saved = Boolean(later.savedArticleId);
  const sameFolder = saved && folderId === later.savedFolderId;
  const busy = later.adding || later.enriching;

  if (dom.laterPageTitle) {
    let text;
    if (later.loadingPage) text = '正在读取当前页面…';
    else if (!hasPage) text = '当前页面不可保存';
    else text = later.pageTitle || later.pageHost || '当前页面';
    dom.laterPageTitle.textContent = text;
    dom.laterPageTitle.title = hasPage ? later.pageTitle : later.pageError || '';
    dom.laterPageTitle.classList.toggle('is-error', !later.loadingPage && !hasPage);
  }
  if (dom.laterPageHost) {
    dom.laterPageHost.textContent = hasPage ? later.pageHost || '' : '';
    dom.laterPageHost.hidden = !hasPage || !later.pageHost;
  }

  if (dom.laterFolder) {
    const sorted = [...state.folders].sort(
      (a, b) =>
        (Number(a.order) || 0) - (Number(b.order) || 0) ||
        String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN'),
    );
    const optionsKey = sorted.map((folder) => `${folder.id}\u0001${folder.name}`).join('\u0002');
    if (dom.laterFolder.dataset.optionsKey !== optionsKey) {
      dom.laterFolder.replaceChildren();
      const addOption = (value, label) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        dom.laterFolder.appendChild(option);
      };
      addOption(UNCATEGORIZED_ID, UNCATEGORIZED_LABEL);
      for (const folder of sorted) addOption(folder.id, folder.name || '未命名分组');
      dom.laterFolder.dataset.optionsKey = optionsKey;
    }
    if (dom.laterFolder.value !== folderId) dom.laterFolder.value = folderId;
    dom.laterFolder.disabled = later.loadingPage || busy || !hasPage;
  }

  const canSave = !later.loadingPage && hasPage && !busy;
  let label = '加入稍后阅读';
  if (later.adding) label = '正在保存…';
  else if (later.enriching) label = '保存正文…';
  else if (saved && sameFolder) label = later.savedHasFull ? '已加入稍后阅读' : '保存正文';
  else if (saved) label = '更新分组';
  if (dom.laterAddLabel) dom.laterAddLabel.textContent = label;
  if (dom.laterAddBtn) {
    dom.laterAddBtn.disabled = !canSave || (saved && sameFolder && later.savedHasFull);
    dom.laterAddBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    dom.laterAddBtn.dataset.state = saved ? (sameFolder ? 'saved' : 'move') : 'new';
    dom.laterAddBtn.title = !hasPage
      ? later.pageError || '当前标签页不可保存'
      : saved && sameFolder && later.savedHasFull
        ? '当前页面已在稍后阅读中'
        : '';
  }

  let hint = '';
  let hintKind = '';
  if (later.loadingPage) {
    hint = '正在读取当前页面…';
  } else if (!hasPage) {
    hint = later.pageError || '当前标签页不是可保存的网页（仅支持 http/https）。';
    hintKind = 'error';
  } else if (later.adding) {
    hint = '正在保存到稍后阅读…';
  } else if (later.enriching) {
    hint = '已保存链接，正在提取正文快照…';
  } else if (saved && sameFolder) {
    const groupName = getLaterFolderName(folderId);
    hint = later.savedHasFull
      ? `已保存到「${groupName}」，正文已缓存，可离线阅读。`
      : `已保存到「${groupName}」；正文将在打开文章时自动提取。`;
  } else if (saved) {
    hint = `当前保存在「${getLaterFolderName(later.savedFolderId)}」，点击「更新分组」移动到「${getLaterFolderName(folderId)}」。`;
  } else if (hasPage) {
    hint = '选择一个分组，把当前页面存起来稍后再看。';
  } else {
    hint = '在文章网页点击扩展图标即可保存当前页面。';
  }
  if (dom.laterHint) {
    dom.laterHint.textContent = hint;
    dom.laterHint.dataset.kind = hintKind;
  }
  dom.laterCard.dataset.state = later.loadingPage
    ? 'loading'
    : !hasPage
      ? 'unavailable'
      : saved
        ? sameFolder
          ? 'saved'
          : 'move'
        : 'ready';
}

/** 正文快照在后台补全；失败不影响链接已保存，阅读器打开时会自动提取。 */
async function enrichLaterArticle(articleId, url) {
  state.later.enriching = true;
  renderLaterCard();
  try {
    const full = await fetchFullText(url, { timeoutMs: 12000 });
    if (!full?.contentHtml) throw new Error('没有可保存的正文');
    const enriched = await sendToBackground(MSG.ENRICH_READ_LATER, {
      articleId,
      title: full.title || '',
      contentHtml: full.contentHtml,
      contentText: full.contentText || '',
      excerpt: full.excerpt || '',
      byline: full.byline || '',
      fetchedAt: Number(full.fetchedAt) || Date.now(),
    });
    if (state.later.pageUrl === url) {
      state.later.savedHasFull = Boolean(enriched?.article?.fullContentHtml);
      state.later.savedArticleId = enriched?.article?.id || articleId;
      state.later.savedFolderId = normalizeLaterFolder(enriched?.article?.savedFolderId);
      await loadData({ silent: true }).catch(() => {});
    }
  } catch {
    // 提取失败：保留已保存的链接与标题，稍后在阅读器里自动重试
  } finally {
    state.later.enriching = false;
    renderLaterCard();
  }
}

async function handleAddReadLater() {
  if (state.later.adding || state.later.enriching) return;
  // 点击时再确认一次活动标签页，避免 popup 打开后切换了页面
  await refreshActivePage();
  const url = state.later.pageUrl;
  if (!isHttpUrl(url)) {
    showToast(state.later.pageError || '当前标签页不是可保存的网页（仅支持 http/https）', 'info');
    return;
  }
  const folderId = normalizeLaterFolder(state.later.folderId);
  const alreadySaved = Boolean(state.later.savedArticleId);
  const previousFolder = state.later.savedFolderId;
  if (alreadySaved && folderId === previousFolder && state.later.savedHasFull) {
    showToast('当前页面已在稍后阅读中', 'info');
    return;
  }

  const title = state.later.pageTitle || getHostname(url) || '稍后阅读';
  state.later.adding = true;
  renderLaterCard();
  let result;
  try {
    result = await sendToBackground(MSG.ADD_READ_LATER, { url, title, folderId });
  } catch (error) {
    state.later.adding = false;
    renderLaterCard();
    showToast(`加入稍后阅读失败：${error?.message || '请稍后重试'}`, 'error');
    return;
  }

  state.later.adding = false;
  state.later.userPicked = true;
  state.later.savedArticleId = result?.article?.id || '';
  state.later.savedFolderId = normalizeLaterFolder(result?.article?.savedFolderId);
  state.later.savedHasFull = Boolean(result?.article?.fullContentHtml);
  state.later.folderId = normalizeLaterFolder(result?.article?.savedFolderId);
  await loadData({ silent: true }).catch(() => {});
  renderLaterCard();

  const groupName = getLaterFolderName(state.later.folderId);
  if (!result?.alreadyExists) showToast(`已加入稍后阅读 · ${groupName}`, 'success');
  else if (alreadySaved && previousFolder !== state.later.savedFolderId) {
    showToast(`已更新分组：${groupName}`, 'success');
  }

  if (state.later.savedArticleId && !state.later.savedHasFull) {
    await enrichLaterArticle(state.later.savedArticleId, url);
  }
}

function handleLaterFolderChange() {
  if (!dom.laterFolder) return;
  state.later.folderId = normalizeLaterFolder(dom.laterFolder.value);
  state.later.userPicked = true;
  renderLaterCard();
}

async function loadData({ silent = false } = {}) {
  state.lastLoadAt = Date.now();
  if (!silent) {
    state.loading = true;
    state.loadError = '';
    render();
  }
  try {
    const [feeds, folders, articles, lastRefreshAt] = await Promise.all([
      getFeeds(),
      getFolders(),
      getAllArticles(),
      getMeta('lastRefreshAt').catch(() => 0),
    ]);
    const counts = computeCounts(feeds, articles, folders);
    const unreadArticles = sortArticles(
      articles.filter((article) => article && !article.read && article.id),
      'newest',
    );
    state.feeds = feeds;
    state.folders = Array.isArray(folders) ? folders : [];
    state.articles = articles;
    state.unread = counts.unread;
    state.starred = counts.starred;
    state.total = counts.all;
    state.recent = unreadArticles.slice(0, MAX_RECENT);
    state.lastRefreshAt = Math.max(state.lastRefreshAt, Number(lastRefreshAt) || 0);
    state.loadError = '';
    state.loading = false;
    // 数据加载完成后同步“当前页是否已保存 / 所在分组”，用户手动选过分组时不覆盖
    syncLaterSavedState({ resetFolder: !state.later.userPicked });
    render();
  } catch (error) {
    state.loading = false;
    state.loadError = error?.message || '读取本地数据失败';
    render();
  }
}

function render() {
  renderStats();
  renderLaterCard();
  renderList();
  renderRefreshButton();
  renderLastRefresh();
}

function renderStats() {
  if (dom.unreadCount) dom.unreadCount.textContent = String(state.unread);
  if (dom.feedCount) dom.feedCount.textContent = String(state.feeds.length);
}

function renderList() {
  const list = dom.articleList;
  if (!list) return;
  list.replaceChildren();

  if (state.loading) {
    list.hidden = false;
    list.setAttribute('aria-busy', 'true');
    for (let i = 0; i < 3; i += 1) list.append(buildSkeletonRow());
    if (dom.viewAllBtn) dom.viewAllBtn.hidden = true;
    if (dom.empty) dom.empty.hidden = true;
    return;
  }

  list.removeAttribute('aria-busy');
  // 稍后阅读的文章同样进入“最近未读”，即使尚未订阅任何 RSS 源也应展示
  const hasItems = !state.loadError && state.recent.length > 0;

  if (!hasItems) {
    list.hidden = true;
    if (dom.viewAllBtn) dom.viewAllBtn.hidden = true;
    renderEmpty();
    return;
  }

  list.hidden = false;
  if (dom.empty) dom.empty.hidden = true;
  if (dom.viewAllBtn) dom.viewAllBtn.hidden = false;

  const feedMap = new Map(withReadLaterFeed(state.feeds, state.articles).map((feed) => [feed.id, feed]));
  const fragment = document.createDocumentFragment();
  for (const article of state.recent) {
    fragment.append(buildArticleRow(article, feedMap));
  }
  list.append(fragment);
}

function buildSkeletonRow() {
  const li = h('li', 'article-row article-row--skeleton');
  li.setAttribute('aria-hidden', 'true');
  const dot = h('span', 'sk-dot');
  const body = h('span', 'sk-body');
  body.append(
    h('span', 'sk-line sk-line--1'),
    h('span', 'sk-line sk-line--2'),
    h('span', 'sk-line sk-line--meta'),
  );
  li.append(dot, body);
  return li;
}

function buildArticleRow(article, feedMap) {
  const li = h('li', 'article-row');
  const btn = h('button', 'article-item');
  btn.type = 'button';
  btn.setAttribute('data-testid', 'popup-article-item');
  btn.setAttribute('data-article-id', String(article.id));

  const title = String(article.title || '').trim() || '无标题文章';
  btn.setAttribute('aria-label', `阅读文章：${title}`);
  btn.title = title;

  const dot = h('span', 'article-dot');
  dot.setAttribute('aria-hidden', 'true');

  const body = h('span', 'article-body');
  const titleEl = h('span', 'article-title', title);
  const meta = h('span', 'article-meta');

  const feed = feedMap.get(article.feedId);
  const feedTitle =
    String(feed?.title || '').trim() ||
    getHostname(feed?.siteUrl || feed?.url || '') ||
    '未知订阅';

  const feedEl = h('span', 'article-feed');
  const feedDot = h('span', 'feed-dot');
  feedDot.setAttribute('aria-hidden', 'true');
  feedDot.style.setProperty(
    '--feed-color',
    safeColor(feed?.color) || colorForString(feedTitle || article.feedId || 'rss'),
  );
  feedEl.append(feedDot, h('span', 'feed-name', feedTitle));
  meta.append(feedEl);

  const timestamp = Number(article.publishedAt) || Number(article.fetchedAt) || 0;
  const timeText = formatRelativeTime(timestamp);
  if (timeText) {
    const sep = h('span', 'meta-sep', '·');
    sep.setAttribute('aria-hidden', 'true');
    const timeEl = h('span', 'article-time', timeText);
    timeEl.dataset.relativeTime = String(timestamp);
    meta.append(sep, timeEl);
  }

  body.append(titleEl, meta);

  const arrow = h('span', 'article-arrow');
  arrow.setAttribute('aria-hidden', 'true');
  arrow.innerHTML = icon('chevron-right', { size: 15, strokeWidth: 2 });

  btn.append(dot, body, arrow);
  li.append(btn);
  return li;
}

function makeEmptyAction({ label, iconName, variant = 'primary', testid, onClick }) {
  const btn = h(
    'button',
    variant === 'primary' ? 'btn-primary empty-primary' : 'btn-secondary empty-secondary',
  );
  btn.type = 'button';
  if (testid) btn.setAttribute('data-testid', testid);
  const ic = h('span', 'btn-icon');
  ic.setAttribute('aria-hidden', 'true');
  ic.innerHTML = icon(iconName, { size: 15, strokeWidth: 1.9 });
  btn.append(ic, h('span', '', label));
  btn.addEventListener('click', () => {
    Promise.resolve()
      .then(() => onClick())
      .catch(() => {});
  });
  return btn;
}

function renderEmpty() {
  const el = dom.empty;
  if (!el) return;
  el.replaceChildren();
  if (state.loading) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.className = 'empty';

  const savedCount = state.articles.filter((article) => article?.feedId === READ_LATER_FEED_ID).length;
  let config;
  if (state.loadError) {
    config = {
      variant: 'error',
      icon: 'alert-triangle',
      title: '暂时读不到数据',
      text: '读取本地数据时出了点问题，请重试。',
      detail: state.loadError,
      actions: [
        {
          label: '重试',
          iconName: 'refresh',
          testid: 'popup-empty-retry-btn',
          onClick: () => loadData(),
        },
      ],
    };
  } else if (!state.feeds.length && !savedCount) {
    config = {
      variant: 'no-feeds',
      icon: 'rss',
      title: '还没有订阅',
      text: '把喜欢的网站收进来，让好文章安静地来找你。',
      actions: [
        {
          label: '添加第一个订阅',
          iconName: 'plus',
          testid: 'popup-empty-add-btn',
          onClick: () => openReader('?add=1'),
        },
        {
          label: '订阅当前页面',
          iconName: 'link',
          variant: 'secondary',
          testid: 'popup-empty-subscribe-btn',
          onClick: handleSubscribeTab,
        },
      ],
    };
  } else if (!state.articles.length) {
    config = {
      variant: 'no-articles',
      icon: 'inbox',
      title: '订阅里还没有文章',
      text: '试试刷新一下订阅，或者去阅读器里添加更多内容。',
      actions: [
        {
          label: '刷新订阅',
          iconName: 'refresh',
          testid: 'popup-empty-refresh-btn',
          onClick: handleRefresh,
        },
        {
          label: '打开阅读器',
          iconName: 'book-open',
          variant: 'secondary',
          testid: 'popup-empty-open-btn',
          onClick: () => openReader(''),
        },
      ],
    };
  } else {
    config = {
      variant: 'all-read',
      icon: 'check-check',
      title: '今天的文章都读完了',
      text: state.feeds.length
        ? `已订阅 ${state.feeds.length} 个源，共 ${state.total} 篇文章。去阅读器看看收藏，或者等下一次更新。`
        : `稍后阅读里有 ${savedCount} 篇已读文章。去阅读器再翻翻，或者保存新的网页稍后再看。`,
      actions: [
        {
          label: '打开阅读器',
          iconName: 'book-open',
          testid: 'popup-empty-open-btn',
          onClick: () => openReader(''),
        },
        ...(savedCount > 0
          ? [
              {
                label: '查看稍后阅读',
                iconName: 'bookmark',
                variant: 'secondary',
                testid: 'popup-empty-later-btn',
                onClick: () => openReader('?view=read_later'),
              },
            ]
          : []),
        ...(state.starred > 0
          ? [
              {
                label: '查看收藏',
                iconName: 'star',
                variant: 'secondary',
                testid: 'popup-empty-starred-btn',
                onClick: () => openReader('?view=starred'),
              },
            ]
          : []),
      ],
    };
  }

  el.classList.add(`empty--${config.variant}`);
  el.dataset.variant = config.variant;

  const art = h('div', 'empty-art');
  art.setAttribute('aria-hidden', 'true');
  const ringOuter = h('span', 'empty-ring empty-ring--outer');
  const ringInner = h('span', 'empty-ring empty-ring--inner');
  const badge = h('span', 'empty-badge');
  badge.innerHTML = icon(config.icon, { size: 26, strokeWidth: 1.7 });
  art.append(ringOuter, ringInner, badge);

  const actions = h('div', 'empty-actions');
  for (const action of config.actions) actions.append(makeEmptyAction(action));

  el.append(art, h('h3', 'empty-title', config.title), h('p', 'empty-text', config.text));
  if (config.detail) el.append(h('p', 'empty-detail', config.detail));
  el.append(actions);
}

function renderRefreshButton() {
  const btn = dom.refreshBtn;
  if (!btn) return;
  const busy = isRefreshing();
  btn.disabled = busy;
  btn.classList.toggle('is-spinning', busy);
  btn.setAttribute('aria-busy', busy ? 'true' : 'false');
  btn.title = busy ? '正在刷新订阅…' : '刷新全部订阅';
  btn.setAttribute('aria-label', busy ? '正在刷新订阅' : '刷新全部订阅');
  if (dom.refreshText) dom.refreshText.textContent = busy ? '刷新中' : '刷新';
}

function renderLastRefresh() {
  if (!dom.lastRefresh) return;
  let text;
  let title = '';
  if (isRefreshing()) {
    text = '正在刷新订阅…';
  } else if (state.loading) {
    text = '正在加载…';
  } else if (state.lastRefreshAt) {
    text = `最近更新：${formatRelativeTime(state.lastRefreshAt) || '刚刚'}`;
    title = `最近更新：${formatDateTime(state.lastRefreshAt)}`;
  } else {
    text = '尚未刷新';
  }
  dom.lastRefresh.textContent = text;
  if (title) dom.lastRefresh.title = title;
  else dom.lastRefresh.removeAttribute('title');
}

function syncRefreshUi() {
  renderRefreshButton();
  renderLastRefresh();
}

function updateRelativeTimes() {
  if (dom.articleList) {
    for (const node of dom.articleList.querySelectorAll('[data-relative-time]')) {
      const timestamp = Number(node.dataset.relativeTime) || 0;
      const text = formatRelativeTime(timestamp);
      if (text) node.textContent = text;
    }
  }
  renderLastRefresh();
}

/* ------------------------------------------------------------------ */
/* 主题                                                                */
/* ------------------------------------------------------------------ */

function syncThemeUi() {
  const pref = normalizeTheme(state.theme);
  const meta = THEME_META[pref];
  const next = THEME_META[nextThemePref(pref)];
  if (dom.themeIcon) dom.themeIcon.innerHTML = icon(meta.icon, { size: 17, strokeWidth: 1.8 });
  if (dom.themeBtn) {
    dom.themeBtn.title = `主题：${meta.label}（点击切换为${next.label}）`;
    dom.themeBtn.setAttribute(
      'aria-label',
      `切换主题：当前${meta.label}，点击切换为${next.label}`,
    );
    dom.themeBtn.dataset.themePref = pref;
  }
}

async function initTheme() {
  let settings = null;
  try {
    settings = await getSettings();
  } catch {
    settings = null;
  }
  const fallback = normalizeTheme(document.documentElement.dataset.themePref);
  state.theme = normalizeTheme(settings?.theme ?? fallback);
  applyTheme(state.theme);
  syncThemeUi();

  try {
    const off = onSettingsChanged((next) => {
      const nextTheme = normalizeTheme(next?.theme);
      if (nextTheme !== state.theme) {
        state.theme = nextTheme;
        applyTheme(nextTheme);
      }
      syncThemeUi();
    });
    if (typeof off === 'function') state.unsubs.push(off);
  } catch {
    // 存储不可用时仅使用本地主题
  }

  try {
    const offSystem = watchSystemTheme(
      () => state.theme,
      () => syncThemeUi(),
    );
    if (typeof offSystem === 'function') state.unsubs.push(offSystem);
  } catch {
    // 忽略 matchMedia 不可用的情况
  }
}

/** 串行保存主题偏好，避免快速连点时写入顺序错乱。 */
function persistTheme() {
  state.themeSaveQueue = state.themeSaveQueue
    .catch(() => {})
    .then(async () => {
      try {
        await saveSettings({ theme: state.theme });
      } catch {
        showToast('主题已切换，但未能保存偏好', 'error');
      }
    });
  return state.themeSaveQueue;
}

async function handleThemeClick() {
  const next = nextThemePref(state.theme);
  state.theme = next;
  applyTheme(next);
  syncThemeUi();
  showToast(`主题：${THEME_META[next].label}`, 'info');
  await persistTheme();
}

/* ------------------------------------------------------------------ */
/* 快捷操作                                                            */
/* ------------------------------------------------------------------ */

async function openReader(query = '') {
  try {
    await openReaderPage(query);
  } catch (error) {
    const message = error?.message || '';
    showToast(message ? `无法打开阅读器：${message}` : '无法打开阅读器，请稍后重试', 'error');
  }
}

function openArticle(articleId) {
  const id = String(articleId || '').trim();
  if (!id) return Promise.resolve();
  return openReader(`?article=${encodeURIComponent(id)}`);
}

function handleArticleListClick(event) {
  const target = event.target instanceof Element ? event.target.closest('[data-testid="popup-article-item"]') : null;
  if (!target) return;
  const articleId = target.getAttribute('data-article-id') || '';
  if (!articleId) return;
  void openArticle(articleId);
}

/**
 * 订阅当前标签页：仅在能拿到 http/https 地址时打开 reader.html?add=<encoded>。
 * 弹窗被直接作为普通页面打开时，当前标签是扩展页，拿不到 http(s) 地址，给友好提示。
 */
async function handleSubscribeTab() {
  let pageUrl = '';
  try {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
      showToast('当前环境无法读取标签页地址，请手动添加订阅', 'info');
      return;
    }
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = Array.isArray(tabs) ? tabs[0] : null;
    const rawUrl =
      typeof tab?.url === 'string' && tab.url
        ? tab.url
        : typeof tab?.pendingUrl === 'string'
          ? tab.pendingUrl
          : '';
    if (!isHttpUrl(rawUrl)) {
      showToast('当前页面不是可订阅的网页（仅支持 http/https），请切换到网站页面后再试', 'info');
      return;
    }
    pageUrl = rawUrl;
  } catch {
    showToast('无法读取当前页面地址，请切换到网站页面后重试', 'error');
    return;
  }
  await openReader(`?add=${encodeURIComponent(pageUrl)}`);
}

/* ------------------------------------------------------------------ */
/* 刷新                                                                */
/* ------------------------------------------------------------------ */

/** 保证刷新旋转状态至少展示 MIN_REFRESH_SPIN_MS，避免本地/快速源下闪烁。 */
async function ensureMinSpin(startedAt) {
  const remaining = MIN_REFRESH_SPIN_MS - (Date.now() - startedAt);
  if (remaining > 0) await sleep(remaining);
}

async function handleRefresh() {
  if (isRefreshing()) return;
  const startedAt = Date.now();
  state.manualRefreshing = true;
  syncRefreshUi();
  try {
    const result = await sendToBackground(MSG.REFRESH_ALL, { reason: 'manual' });
    const at = Number(result?.at) || Date.now();
    state.lastRefreshAt = Math.max(state.lastRefreshAt, at);
    await loadData({ silent: true });
    await ensureMinSpin(startedAt);

    const added = Number(result?.added) || 0;
    const failed = Number(result?.failed) || 0;
    if (failed > 0 && added === 0) {
      showToast(`刷新完成，但有 ${failed} 个订阅失败`, 'error');
    } else if (failed > 0) {
      showToast(`新增 ${added} 篇文章，${failed} 个订阅失败`, 'info');
    } else if (added > 0) {
      showToast(`已更新：新增 ${added} 篇文章`, 'success');
    } else {
      showToast('已是最新', 'success');
    }
  } catch (error) {
    await ensureMinSpin(startedAt);
    const message = error?.message || '刷新失败，请稍后重试';
    showToast(message.includes('刷新') ? message : `刷新失败：${message}`, 'error');
  } finally {
    state.manualRefreshing = false;
    state.refreshing = false;
    state.suppressEventToastUntil = Date.now() + EVENT_TOAST_SUPPRESS_MS;
    syncRefreshUi();
  }
}

async function initRefreshState() {
  try {
    const info = await sendToBackground(MSG.GET_REFRESH_STATE, {});
    if (!info || typeof info !== 'object') return;
    if (typeof info.refreshing === 'boolean') state.refreshing = info.refreshing;
    const at = Number(info.lastRefreshAt) || 0;
    if (at > state.lastRefreshAt) state.lastRefreshAt = at;
    syncRefreshUi();
  } catch {
    // 后台暂未就绪时静默降级：刷新按钮仍可点击，点击后会显示明确错误提示
  }
}

/* ------------------------------------------------------------------ */
/* 后台事件                                                            */
/* ------------------------------------------------------------------ */

async function handleDataChanged(payload = {}) {
  const summary = payload?.summary;
  const at = Number(summary?.at) || 0;
  if (at > state.lastRefreshAt) state.lastRefreshAt = at;
  await loadData({ silent: true });

  if (state.manualRefreshing || Date.now() < state.suppressEventToastUntil) return;
  if (payload?.reason !== 'refresh') return;
  const added = Number(summary?.added) || 0;
  const failed = Number(summary?.failed) || 0;
  if (added > 0) {
    showToast(`已更新：新增 ${added} 篇文章`, 'success');
  } else if (failed > 0) {
    showToast(`刷新完成，${failed} 个订阅失败`, 'error');
  }
}

function handleBackgroundEvent(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === EVENT.REFRESH_STATE) {
    const refreshing = Boolean(message.payload?.refreshing);
    if (state.refreshing !== refreshing) {
      state.refreshing = refreshing;
      syncRefreshUi();
    }
    return;
  }
  if (message.type === EVENT.DATA_CHANGED) {
    void handleDataChanged(message.payload || {}).catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* 事件绑定与生命周期                                                  */
/* ------------------------------------------------------------------ */

/**
 * 弹窗直接作为普通标签页打开时，用户从阅读器切回来（或窗口重新获得焦点）后
 * 重新读取 DB，避免阅读器里标记已读后这里的未读数过期。
 */
function handlePageResume() {
  if (document.visibilityState === 'hidden') return;
  if (state.loading || state.manualRefreshing) return;
  // 窗口重新获得焦点时刷新当前标签页（例如以普通页面方式打开 popup 调试），再按需重读数据
  void refreshActivePage().catch(() => {});
  if (Date.now() - state.lastLoadAt < 800) return;
  void loadData({ silent: true }).catch(() => {});
}

function bindEvents() {
  dom.refreshBtn?.addEventListener('click', () => {
    void handleRefresh().catch(() => {});
  });
  dom.openReaderBtn?.addEventListener('click', () => {
    void openReader('');
  });
  dom.addFeedBtn?.addEventListener('click', () => {
    void openReader('?add=1');
  });
  dom.manageBtn?.addEventListener('click', () => {
    void openReader('?manage=1');
  });
  dom.settingsBtn?.addEventListener('click', () => {
    void openReader('?settings=1');
  });
  dom.subscribeTabBtn?.addEventListener('click', () => {
    void handleSubscribeTab().catch(() => {});
  });
  dom.laterFolder?.addEventListener('change', handleLaterFolderChange);
  dom.laterAddBtn?.addEventListener('click', () => {
    void handleAddReadLater().catch(() => {});
  });
  dom.themeBtn?.addEventListener('click', () => {
    void handleThemeClick().catch(() => {});
  });
  dom.viewAllBtn?.addEventListener('click', () => {
    void openReader('?view=unread');
  });
  dom.articleList?.addEventListener('click', handleArticleListClick);
  document.addEventListener('visibilitychange', handlePageResume);
  window.addEventListener('focus', handlePageResume);
}

function startRelativeTimer() {
  if (state.relativeTimer) clearInterval(state.relativeTimer);
  state.relativeTimer = setInterval(updateRelativeTimes, RELATIVE_REFRESH_MS);
}

function cleanup() {
  for (const off of state.unsubs.splice(0)) {
    try {
      if (typeof off === 'function') off();
    } catch {
      // 忽略取消监听失败
    }
  }
  document.removeEventListener('visibilitychange', handlePageResume);
  window.removeEventListener('focus', handlePageResume);
  if (state.toastTimer) clearTimeout(state.toastTimer);
  if (state.relativeTimer) clearInterval(state.relativeTimer);
  state.toastTimer = null;
  state.relativeTimer = null;
}

async function init() {
  cacheDom();
  hydrateIcons();
  if (dom.appVersion) dom.appVersion.textContent = `v${APP_VERSION}`;
  bindEvents();

  try {
    const off = onBackgroundEvent(handleBackgroundEvent);
    if (typeof off === 'function') state.unsubs.push(off);
  } catch {
    // 后台事件不可用时，手动刷新仍可工作
  }
  window.addEventListener('pagehide', cleanup, { once: true });

  render();
  startRelativeTimer();

  await Promise.allSettled([loadData(), initRefreshState(), initTheme(), refreshActivePage()]);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void init().catch(handleInitFailure);
  }, { once: true });
} else {
  void init().catch(handleInitFailure);
}

function handleInitFailure(error) {
  state.loading = false;
  state.loadError = error?.message || '弹窗初始化失败';
  try {
    render();
  } catch {
    // 页面结构异常时不再抛出，避免未捕获异常
  }
}
