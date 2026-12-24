/**
 * 拾光 RSS — 阅读器主控制器
 *
 * 职责：
 *  - 读取 IndexedDB / settings，渲染三栏（侧栏、文章列表、阅读区）
 *  - 订阅添加（探测 / 候选 / 预览 / 分组）、管理、编辑、删除、OPML 导入导出
 *  - 阅读：收藏、已读、全文提取（自动/手动、缓存、失败回退）、字号、主题
 *  - 键盘快捷键、弹窗焦点管理、toast、响应式抽屉 / 窄屏阅读
 *
 * 约定：
 *  - 动态文本一律使用 textContent / DOM API；只有静态图标（icons.js）与净化后的正文使用 innerHTML。
 *  - 所有后台调用走 core/messaging.js；不直接抓取订阅源。
 *  - 正文渲染前必须经 sanitizeArticleHtml；全文提取使用 fetchFullText。
 */

import {
  APP_NAME,
  APP_VERSION,
  DEFAULT_SETTINGS,
  FULLTEXT_MIN_LENGTH,
  KEYBOARD_SHORTCUTS,
  MSG,
  READ_LATER_FEED_ID,
  READ_LATER_TITLE,
  READER_FONT_MAX,
  READER_FONT_MIN,
  SUGGESTED_FEEDS,
  UNCATEGORIZED_ID,
  UNCATEGORIZED_LABEL,
  VIEW_META,
} from '../core/constants.js';
import {
  bulkUpdateArticles,
  clearAllData,
  deleteFeed,
  deleteFolder,
  getAllArticles,
  getFeeds,
  getFolders,
  getMeta,
  saveFolder,
  updateArticle,
  updateFeed,
  updateFolder,
} from '../core/db.js';
import { getSettings, onSettingsChanged, saveSettings } from '../core/settings.js';
import { onBackgroundEvent, sendToBackground } from '../core/messaging.js';
import {
  computeCounts,
  filterArticles,
  findNeighborArticle,
  getReadLaterGroupName,
  groupFeeds,
  withReadLaterFeed,
} from '../core/selectors.js';
import {
  clamp,
  colorForString,
  debounce,
  escapeHtml,
  estimateReadingTime,
  formatDateTime,
  formatFullDate,
  formatReadingTime,
  formatRelativeTime,
  getHostname,
  getInitial,
  isHttpUrl,
  normalizeUrl,
  normalizeWhitespace,
  stripHtml,
  truncate,
  uid,
} from '../core/utils.js';
import { applyTheme, watchSystemTheme } from './theme.js';
import { icon } from './icons.js';
import { sanitizeArticleHtml } from '../core/sanitize.js';
import { fetchFullText } from '../core/fulltext.js';
import hljs from '../../vendor/highlight.js';

/* ========================================================================== */
/* 常量与状态                                                                  */
/* ========================================================================== */

const THEME_CYCLE = ['system', 'dark', 'light'];
const THEME_LABEL = { system: '跟随系统', light: '纸感浅色', dark: '深色夜读' };
const COLLAPSED_KEY = 'sg-collapsed-folders';
const MODAL_NAMES = ['add-feed', 'manage-feeds', 'edit-feed', 'confirm', 'settings', 'shortcuts', 'add-folder'];
const MODAL_IDS = {
  'add-feed': 'add-feed-modal',
  'manage-feeds': 'manage-feeds-modal',
  'edit-feed': 'edit-feed-modal',
  confirm: 'confirm-modal',
  settings: 'settings-modal',
  shortcuts: 'shortcuts-modal',
  'add-folder': 'add-folder-modal',
};

const state = {
  ready: false,
  feeds: [],
  folders: [],
  articles: [],
  settings: { ...DEFAULT_SETTINGS },
  lastRefreshAt: 0,
  view: 'all',
  feedId: null,
  folderId: null,
  /** 稍后阅读视图中选中的分组（null 表示全部稍后阅读） */
  laterFolderId: null,
  query: '',
  sort: 'newest',
  selectedArticleId: null,
  fullTextMode: 'feed',
  fullTextLoading: false,
  fullTextError: '',
  refreshing: false,
  manualRefreshing: false,
  feedRefreshing: new Set(),
  collapsedFolders: new Set(),
  autoTried: new Set(),
  lastRefreshToastAt: 0,
  lastRenderedArticleId: null,
  lastContentKey: '',
};

/** 正在提取全文的文章 ID 集合（跨文章切换时仍会落库缓存）。 */
const fullTextRequests = new Set();
/** 数据重载序号，避免并发 reload 用旧数据覆盖新数据。 */
let dataSeq = 0;

/* ========================================================================== */
/* DOM 引用                                                                    */
/* ========================================================================== */

const $ = (id) => document.getElementById(id);

const els = {
  // 根与侧栏
  app: $('app'),
  sidebar: $('sidebar'),
  sidebarScrim: $('sidebar-scrim'),
  sidebarClose: $('sidebar-close'),
  sidebarToggle: $('sidebar-toggle'),
  addFeedBtn: $('add-feed-btn'),
  feedTree: $('feed-tree'),
  newFolderBtn: $('new-folder-btn'),
  manageFeedsBtn: $('manage-feeds-btn'),
  settingsBtn: $('settings-btn'),
  refreshStatus: $('refresh-status'),
  refreshStatusIcon: $('refresh-status-icon'),
  refreshStatusText: $('refresh-status-text'),
  // 列表
  listTitle: $('list-title'),
  listMeta: $('list-meta'),
  markAllReadBtn: $('mark-all-read-btn'),
  sortBtn: $('sort-btn'),
  sortLabel: $('sort-label'),
  refreshBtn: $('refresh-btn'),
  refreshIcon: $('refresh-icon'),
  searchForm: $('search-form'),
  searchInput: $('search-input'),
  searchClear: $('search-clear'),
  listBody: $('list-body'),
  articleList: $('article-list'),
  listEmpty: $('list-empty'),
  // 阅读区
  readerPane: $('reader-pane'),
  backToList: $('back-to-list'),
  starBtn: $('star-btn'),
  starLabel: $('star-label'),
  readToggleBtn: $('read-toggle-btn'),
  readToggleLabel: $('read-toggle-label'),
  fulltextBtn: $('fulltext-btn'),
  fulltextIcon: $('fulltext-icon'),
  fulltextLabel: $('fulltext-label'),
  removeLaterBtn: $('remove-later-btn'),
  openOriginal: $('open-original'),
  fontDecrease: $('font-decrease'),
  fontIncrease: $('font-increase'),
  themeToggle: $('theme-toggle'),
  themeToggleIcon: $('theme-toggle-icon'),
  readerScroll: $('reader-scroll'),
  readerEmpty: $('reader-empty'),
  onboarding: $('onboarding'),
  onboardingAddBtn: $('onboarding-add-btn'),
  onboardingImportBtn: $('onboarding-import-btn'),
  onboardingSuggestions: $('onboarding-suggestions'),
  articleView: $('article-view'),
  articleFeed: $('article-feed'),
  articleTitle: $('article-title'),
  articleAuthor: $('article-author'),
  articleDate: $('article-date'),
  articleReadingTime: $('article-reading-time'),
  articleFulltextBadge: $('article-fulltext-badge'),
  fulltextNotice: $('fulltext-notice'),
  articleContent: $('article-content'),
  articleFoot: $('article-foot'),
  // 全局
  toastRegion: $('toast-region'),
  opmlFileInput: $('opml-file-input'),
  rowMenu: $('row-menu'),
  loadingSkeleton: $('loading-skeleton'),
  appError: $('app-error'),
  appErrorMessage: $('app-error-message'),
  appErrorRetry: $('app-error-retry'),
  // 添加订阅
  addFeedModal: $('add-feed-modal'),
  addFeedClose: $('add-feed-close'),
  addFeedForm: $('add-feed-form'),
  feedUrlInput: $('feed-url-input'),
  probeBtn: $('probe-feed-btn'),
  probeIcon: $('probe-icon'),
  probeLabel: $('probe-label'),
  addFeedError: $('add-feed-error'),
  feedCandidates: $('feed-candidates'),
  candidateList: $('candidate-list'),
  addBackBtn: $('add-back-btn'),
  feedPreview: $('feed-preview'),
  previewAvatar: $('preview-avatar'),
  previewTitle: $('preview-title'),
  previewSite: $('preview-site'),
  previewCount: $('preview-count'),
  previewDesc: $('preview-desc'),
  previewItems: $('preview-items'),
  addBackBtn2: $('add-back-btn-2'),
  addSuggestionsSection: $('add-suggestions-section'),
  addSuggestions: $('add-suggestions'),
  addOptions: $('add-options'),
  feedFolderSelect: $('feed-folder-select'),
  newFolderInline: $('new-folder-inline'),
  newFolderInlineRow: $('new-folder-inline-row'),
  newFolderName: $('new-folder-name'),
  newFolderCreate: $('new-folder-create'),
  newFolderCancel: $('new-folder-cancel'),
  newFolderError: $('new-folder-error'),
  addModalImportBtn: $('add-modal-import-btn'),
  addFeedCancel: $('add-feed-cancel'),
  confirmAddBtn: $('confirm-add-feed'),
  confirmAddLabel: $('confirm-add-label'),
  // 管理订阅
  manageFeedsModal: $('manage-feeds-modal'),
  manageModalClose: $('manage-modal-close'),
  manageSubtitle: $('manage-subtitle'),
  manageFeedList: $('manage-feed-list'),
  manageEmpty: $('manage-empty'),
  manageEmptyAdd: $('manage-empty-add'),
  manageAddBtn: $('manage-add-btn'),
  manageImportBtn: $('manage-import-btn'),
  manageExportBtn: $('manage-export-btn'),
  manageDone: $('manage-done'),
  // 编辑订阅
  editFeedModal: $('edit-feed-modal'),
  editFeedClose: $('edit-feed-close'),
  editFeedTitle: $('edit-feed-title'),
  editFeedFolder: $('edit-feed-folder'),
  editFeedUrl: $('edit-feed-url'),
  editFeedError: $('edit-feed-error'),
  editFeedCancel: $('edit-feed-cancel'),
  editFeedSave: $('edit-feed-save'),
  // 确认
  confirmModal: $('confirm-modal'),
  confirmIcon: $('confirm-icon'),
  confirmTitle: $('confirm-title'),
  confirmMessage: $('confirm-message'),
  confirmCancel: $('confirm-cancel'),
  confirmOk: $('confirm-ok'),
  // 设置
  settingsModal: $('settings-modal'),
  settingsClose: $('settings-close'),
  settingTheme: $('setting-theme'),
  settingMarkRead: $('setting-mark-read'),
  settingAutoFulltext: $('setting-auto-fulltext'),
  settingShowImages: $('setting-show-images'),
  settingFontSize: $('setting-font-size'),
  fontSizeValue: $('setting-font-size-value'),
  settingSort: $('setting-sort'),
  settingRefreshInterval: $('setting-refresh-interval'),
  settingNotify: $('setting-notify'),
  settingsImportBtn: $('settings-import-btn'),
  settingsExportBtn: $('settings-export-btn'),
  settingsClearBtn: $('settings-clear-btn'),
  settingsShortcuts: $('settings-shortcuts'),
  settingsDone: $('settings-done'),
  // 快捷键
  shortcutsModal: $('shortcuts-modal'),
  shortcutsClose: $('shortcuts-close'),
  shortcutsList: $('shortcuts-list'),
  shortcutsDone: $('shortcuts-done'),
  // 分组
  addFolderModal: $('add-folder-modal'),
  addFolderClose: $('add-folder-close'),
  addFolderHeading: $('add-folder-heading'),
  addFolderName: $('add-folder-name'),
  addFolderError: $('add-folder-error'),
  addFolderCancel: $('add-folder-cancel'),
  addFolderSave: $('add-folder-save'),
};

const modalEls = {};
for (const name of MODAL_NAMES) {
  const el = $(MODAL_IDS[name]);
  if (el) modalEls[name] = el;
}

/* ========================================================================== */
/* 小工具                                                                      */
/* ========================================================================== */

/**
 * 创建 DOM 节点。动态文本请用 text 或子节点（textContent）；html 仅用于 icons.js 的静态图标字符串。
 */
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'html') node.innerHTML = value; // 仅可信静态图标
      else if (key === 'dataset') {
        for (const [dataKey, dataValue] of Object.entries(value)) {
          if (dataValue !== null && dataValue !== undefined) node.dataset[dataKey] = String(dataValue);
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [styleKey, styleValue] of Object.entries(value)) {
          if (styleKey.startsWith('--')) node.style.setProperty(styleKey, styleValue);
          else node.style[styleKey] = styleValue;
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

/** 静态图标（来自 icons.js，可信字符串）。 */
function iconSpan(name, size = 16, strokeWidth = 1.8, className = '') {
  return h('span', {
    class: `ico${className ? ` ${className}` : ''}`,
    html: icon(name, { size, strokeWidth }),
  });
}

/** 填充 HTML 中带 data-icon 的静态图标占位。 */
function hydrateStaticIcons() {
  document.querySelectorAll('[data-icon]').forEach((node) => {
    const name = node.dataset.icon;
    if (!name) return;
    const size = Number(node.dataset.iconSize) || 16;
    node.innerHTML = icon(name, { size });
  });
}

/** 规范化用户输入的地址：允许省略协议；本地地址默认 http，其余默认 https。 */
function normalizeInputUrl(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return '';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) {
    let host = '';
    try {
      host = new URL(`http://${text.replace(/^\/+/, '')}`).hostname;
    } catch {
      host = '';
    }
    const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1)$/i.test(host);
    text = `${isLocal ? 'http' : 'https'}://${text.replace(/^\/+/, '')}`;
  }
  return normalizeUrl(text);
}

function safeText(value) {
  return normalizeWhitespace(value ?? '');
}

/* ========================================================================== */
/* Toast                                                                      */
/* ========================================================================== */

const toasts = [];
let toastSeq = 0;

/**
 * 显示一条 toast。
 * @param {string} message
 * @param {'info'|'success'|'error'} [kind]
 * @param {{ action?: {label: string, onClick: Function}, duration?: number }} [options]
 */
function toast(message, kind = 'info', options = {}) {
  const region = els.toastRegion;
  if (!region) return null;
  const { action = null, duration = null } = options;
  const id = ++toastSeq;
  const iconName = kind === 'success' ? 'circle-check' : kind === 'error' ? 'alert-circle' : 'sparkles';
  const el = h(
    'div',
    {
      class: `toast toast-${kind}`,
      'data-testid': 'toast',
      'data-kind': kind,
      role: kind === 'error' ? 'alert' : 'status',
    },
    iconSpan(iconName, 16, 1.9, 'toast-icon'),
    h('span', { class: 'toast-msg', text: String(message ?? '') }),
    action
      ? h('button', {
          type: 'button',
          class: 'toast-action',
          'data-testid': 'toast-action',
          text: action.label || '撤销',
        })
      : null,
    h('button', {
      type: 'button',
      class: 'toast-close',
      'aria-label': '关闭提示',
      title: '关闭提示',
      html: icon('x', { size: 14 }),
    }),
  );

  const entry = { id, el, timer: null };
  const remove = () => {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const index = toasts.indexOf(entry);
    if (index >= 0) toasts.splice(index, 1);
    if (!el.isConnected || el.classList.contains('is-leaving')) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 190);
  };
  entry.remove = remove;

  el.querySelector('.toast-close')?.addEventListener('click', remove);
  if (action && typeof action.onClick === 'function') {
    el.querySelector('.toast-action')?.addEventListener('click', () => {
      remove();
      Promise.resolve()
        .then(() => action.onClick())
        .catch((error) => toast(error?.message || '操作失败，请稍后重试', 'error'));
    });
  }
  // 悬停时暂停自动消失
  el.addEventListener('mouseenter', () => {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  });
  el.addEventListener('mouseleave', () => {
    if (!entry.timer && el.isConnected) entry.timer = setTimeout(remove, 1800);
  });

  // 同时最多 3 条：移除最旧的
  while (toasts.length >= 3) {
    const oldest = toasts[0];
    if (!oldest) break;
    oldest.remove();
  }

  region.appendChild(el);
  toasts.push(entry);
  const ttl = Number(duration) || (action ? 6500 : 3800);
  entry.timer = setTimeout(remove, ttl);
  return entry;
}

/* ========================================================================== */
/* 派生数据                                                                    */
/* ========================================================================== */

function getCounts() {
  return computeCounts(state.feeds, state.articles, state.folders);
}

function getList() {
  return filterArticles(state.articles, {
    view: state.view,
    feedId: state.feedId,
    folderId: state.folderId,
    laterFolderId: state.view === 'read_later' ? state.laterFolderId : null,
    feeds: state.feeds,
    folders: state.folders,
    query: state.query,
    sort: state.sort,
  });
}

function getArticleById(id) {
  return state.articles.find((article) => article.id === id) || null;
}

function getSelectedArticle() {
  return state.selectedArticleId ? getArticleById(state.selectedArticleId) : null;
}

function getFeedById(id) {
  return (
    state.feeds.find((feed) => feed.id === id) ||
    (id === READ_LATER_FEED_ID
      ? { id: READ_LATER_FEED_ID, title: READ_LATER_TITLE, builtin: true, color: '#c96f43', url: '' }
      : null)
  );
}

function getFolderById(id) {
  return state.folders.find((folder) => folder.id === id) || null;
}

function getScopeInfo() {
  if (state.view === 'read_later') {
    const groupName = state.laterFolderId
      ? state.laterFolderId === UNCATEGORIZED_ID
        ? UNCATEGORIZED_LABEL
        : getFolderById(state.laterFolderId)?.name || UNCATEGORIZED_LABEL
      : '';
    return {
      title: groupName ? `${READ_LATER_TITLE} · ${groupName}` : READ_LATER_TITLE,
      type: 'read_later',
    };
  }
  if (state.feedId) {
    return { title: getFeedById(state.feedId)?.title || '订阅', type: 'feed' };
  }
  if (state.folderId) {
    const name = state.folderId === UNCATEGORIZED_ID ? UNCATEGORIZED_LABEL : getFolderById(state.folderId)?.name || '分组';
    return { title: name, type: 'folder' };
  }
  return { title: VIEW_META[state.view]?.label || '全部文章', type: 'view' };
}

/** 用最新文章对象替换内存中的旧对象。 */
function applyArticleUpdate(updated) {
  if (!updated || !updated.id) return;
  const index = state.articles.findIndex((article) => article.id === updated.id);
  if (index >= 0) state.articles[index] = updated;
  else state.articles.push(updated);
}

function syncBadge() {
  return sendToBackground(MSG.SYNC_BADGE).catch(() => {});
}

/* ========================================================================== */
/* 主题 / 字号 / 图片                                                          */
/* ========================================================================== */

function updateFontButtons(size = null) {
  const current = clamp(
    size ?? (Number(state.settings.readerFontSize) || DEFAULT_SETTINGS.readerFontSize),
    READER_FONT_MIN,
    READER_FONT_MAX,
  );
  if (els.fontDecrease) {
    els.fontDecrease.disabled = current <= READER_FONT_MIN;
    els.fontDecrease.title = `缩小字号（当前 ${current}px）`;
    els.fontDecrease.setAttribute('aria-label', `缩小字号（当前 ${current}px）`);
  }
  if (els.fontIncrease) {
    els.fontIncrease.disabled = current >= READER_FONT_MAX;
    els.fontIncrease.title = `放大字号（当前 ${current}px）`;
    els.fontIncrease.setAttribute('aria-label', `放大字号（当前 ${current}px）`);
  }
  if (els.fontSizeValue) els.fontSizeValue.textContent = `${current} px`;
  if (els.settingFontSize) {
    if (document.activeElement !== els.settingFontSize) els.settingFontSize.value = String(current);
    els.settingFontSize.setAttribute('aria-valuetext', `${current} px`);
  }
}

function applyFontSize() {
  const size = clamp(
    Number(state.settings.readerFontSize) || DEFAULT_SETTINGS.readerFontSize,
    READER_FONT_MIN,
    READER_FONT_MAX,
  );
  document.documentElement.style.setProperty('--reader-font-size', `${size}px`);
  updateFontButtons(size);
}

function applyShowImages() {
  if (!els.app) return;
  els.app.classList.toggle('hide-images', !state.settings.showImages);
}

function updateThemeToggle() {
  if (!els.themeToggle) return;
  const pref = ['system', 'light', 'dark'].includes(state.settings.theme) ? state.settings.theme : 'system';
  const iconName = pref === 'dark' ? 'moon' : pref === 'light' ? 'sun' : 'monitor';
  if (els.themeToggleIcon) els.themeToggleIcon.innerHTML = icon(iconName, { size: 17 });
  const label = `主题：${THEME_LABEL[pref]}（点击切换）`;
  els.themeToggle.title = label;
  els.themeToggle.setAttribute('aria-label', label);
  els.themeToggle.dataset.themePref = pref;
}

function syncSettingsControls() {
  const s = state.settings;
  const setSelect = (el, value) => {
    if (el && document.activeElement !== el && el.value !== value) el.value = value;
  };
  setSelect(els.settingTheme, ['system', 'light', 'dark'].includes(s.theme) ? s.theme : 'system');
  setSelect(els.settingSort, s.sortOrder === 'oldest' ? 'oldest' : 'newest');
  setSelect(els.settingRefreshInterval, String(Number(s.refreshInterval) || 0));
  if (els.settingNotify) els.settingNotify.checked = Boolean(s.notifyNewArticles);
  if (els.settingMarkRead) els.settingMarkRead.checked = Boolean(s.markReadOnOpen);
  if (els.settingAutoFulltext) els.settingAutoFulltext.checked = Boolean(s.autoFetchFullText);
  if (els.settingShowImages) els.settingShowImages.checked = Boolean(s.showImages);
  const size = clamp(Number(s.readerFontSize) || DEFAULT_SETTINGS.readerFontSize, READER_FONT_MIN, READER_FONT_MAX);
  if (els.settingFontSize && document.activeElement !== els.settingFontSize) els.settingFontSize.value = String(size);
  if (els.fontSizeValue) els.fontSizeValue.textContent = `${size} px`;
}

function applySettingsToUi() {
  applyTheme(state.settings.theme || 'system');
  applyFontSize();
  applyShowImages();
  updateThemeToggle();
  syncSettingsControls();
}

async function setTheme(theme) {
  const next = ['system', 'light', 'dark'].includes(theme) ? theme : 'system';
  state.settings.theme = next;
  applyTheme(next);
  updateThemeToggle();
  syncSettingsControls();
  try {
    await saveSettings({ theme: next });
  } catch (error) {
    toast(`主题保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function cycleTheme() {
  const current = ['system', 'dark', 'light'].includes(state.settings.theme) ? state.settings.theme : 'system';
  const next = THEME_CYCLE[(THEME_CYCLE.indexOf(current) + 1) % THEME_CYCLE.length];
  await setTheme(next);
}

async function changeFontSize(delta) {
  const current = clamp(
    Number(state.settings.readerFontSize) || DEFAULT_SETTINGS.readerFontSize,
    READER_FONT_MIN,
    READER_FONT_MAX,
  );
  const next = clamp(current + delta, READER_FONT_MIN, READER_FONT_MAX);
  if (next === current) return;
  state.settings.readerFontSize = next;
  applyFontSize();
  try {
    await saveSettings({ readerFontSize: next });
  } catch (error) {
    toast(`字号保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

/** 其他页面（popup）或本页修改设置后同步 UI。 */
function handleSettingsChanged(next) {
  try {
    const prev = state.settings;
    state.settings = { ...DEFAULT_SETTINGS, ...(next || {}) };
    state.sort = state.settings.sortOrder === 'oldest' ? 'oldest' : 'newest';
    applyTheme(state.settings.theme || 'system');
    applyFontSize();
    applyShowImages();
    updateThemeToggle();
    syncSettingsControls();
    if (prev.sortOrder !== state.settings.sortOrder) {
      renderList();
      updateSortButton();
    }
    if (prev.showImages !== state.settings.showImages) {
      renderReader();
    }
    if (!prev.autoFetchFullText && state.settings.autoFetchFullText) {
      const article = getSelectedArticle();
      if (article) maybeAutoFullText(article);
    }
  } catch {
    // 设置同步失败不影响阅读
  }
}

/* ========================================================================== */
/* 骨架屏 / 致命错误                                                           */
/* ========================================================================== */

function hideSkeleton() {
  if (els.loadingSkeleton) els.loadingSkeleton.hidden = true;
}

function showFatalError(error) {
  hideSkeleton();
  if (!els.appError) return;
  els.appError.hidden = false;
  const message = error?.message ? `加载本地数据时出了点问题：${error.message}` : '加载本地数据时出了点问题，请稍后重试。';
  if (els.appErrorMessage) els.appErrorMessage.textContent = message;
}

/* ========================================================================== */
/* 侧栏渲染                                                                    */
/* ========================================================================== */

function buildFolderRow(folder, counts, kind) {
  const virtual = kind === 'uncategorized';
  const active = state.folderId === folder.id && !state.feedId;
  const unread = counts.byFolder[folder.id]?.unread || 0;
  const collapsed = state.collapsedFolders.has(folder.id);
  return h(
    'div',
    {
      class: `folder-row${active ? ' is-active' : ''}${collapsed ? ' is-collapsed' : ''}${virtual ? ' is-virtual' : ''}`,
      'data-testid': virtual ? 'uncategorized-item' : 'folder-item',
      'data-folder-id': folder.id,
      role: 'button',
      tabindex: '0',
      'aria-current': active ? 'true' : null,
      'aria-expanded': String(!collapsed),
      title: virtual ? '未分组订阅' : `分组：${folder.name}`,
    },
    h('button', {
      type: 'button',
      class: 'folder-caret',
      'data-folder-toggle': folder.id,
      'aria-label': collapsed ? `展开分组「${folder.name}」` : `折叠分组「${folder.name}」`,
      'aria-expanded': String(!collapsed),
      html: icon('chevron-down', { size: 14 }),
    }),
    h('span', { class: 'folder-ico', html: icon(virtual ? 'inbox' : 'folder', { size: 15 }) }),
    h('span', { class: 'folder-name', text: folder.name }),
    unread > 0 ? h('span', { class: 'feed-count', text: String(unread) }) : null,
    virtual
      ? null
      : h('button', {
          type: 'button',
          class: 'row-menu-btn',
          'data-row-menu': 'folder',
          'data-folder-id': folder.id,
          'data-testid': 'folder-menu-btn',
          'aria-label': `分组「${folder.name}」更多操作`,
          title: '更多操作',
          html: icon('more-horizontal', { size: 16 }),
        }),
  );
}

function buildFeedRow(feed, counts) {
  const active = state.feedId === feed.id;
  const unread = counts.byFeed[feed.id]?.unread || 0;
  const title = feed.title || getHostname(feed.url) || '未命名订阅';
  const color = feed.color || colorForString(title || feed.id);
  const isRefreshing = state.feedRefreshing.has(feed.id);
  return h(
    'div',
    {
      class: `feed-row${active ? ' is-active' : ''}`,
      'data-testid': 'feed-item',
      'data-feed-id': feed.id,
      role: 'button',
      tabindex: '0',
      'aria-current': active ? 'true' : null,
      title,
    },
    h('span', { class: 'feed-avatar', style: { '--feed-color': color }, text: getInitial(title) }),
    h('span', { class: 'feed-title', text: title }),
    isRefreshing ? iconSpan('loader', 13, 1.9, 'feed-spinner sg-spin') : null,
    feed.lastError && !isRefreshing
      ? h('span', {
          class: 'feed-error-ico',
          title: `上次刷新失败：${feed.lastError}`,
          html: icon('alert-circle', { size: 13 }),
        })
      : null,
    unread > 0 ? h('span', { class: 'feed-count', text: String(unread) }) : null,
    h('button', {
      type: 'button',
      class: 'row-menu-btn',
      'data-row-menu': 'feed',
      'data-feed-id': feed.id,
      'data-testid': 'feed-menu-btn',
      'aria-label': `订阅「${title}」更多操作`,
      title: '更多操作',
      html: icon('more-horizontal', { size: 16 }),
    }),
  );
}

function buildLaterGroupRow(folderId, counts) {
  const active = state.view === 'read_later' && state.laterFolderId === folderId;
  const bucket = counts.laterByFolder?.[folderId] || { all: 0, unread: 0 };
  const label =
    folderId === UNCATEGORIZED_ID ? UNCATEGORIZED_LABEL : getFolderById(folderId)?.name || '分组';
  return h(
    'div',
    {
      class: `feed-row later-row${active ? ' is-active' : ''}`,
      'data-testid': 'later-group-item',
      'data-folder-id': folderId,
      role: 'button',
      tabindex: '0',
      'aria-current': active ? 'true' : null,
      title: `稍后阅读 · ${label}（共 ${bucket.all} 篇）`,
    },
    h('span', {
      class: 'feed-avatar later-avatar',
      'aria-hidden': 'true',
      html: icon('bookmark', { size: 13 }),
    }),
    h('span', { class: 'feed-title', text: READ_LATER_TITLE }),
    bucket.all > 0
      ? h('span', { class: 'feed-count', text: String(bucket.all), title: `共 ${bucket.all} 篇` })
      : null,
  );
}

function renderSidebar() {
  const counts = getCounts();

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    const view = btn.dataset.view;
    const active =
      !state.feedId &&
      !state.folderId &&
      state.view === view &&
      (view !== 'read_later' || !state.laterFolderId);
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
    const countEl = btn.querySelector(`[data-count="${view}"]`);
    if (countEl) {
      const value = view === 'read_later' ? Number(counts.readLater?.all) || 0 : Number(counts[view]) || 0;
      countEl.textContent = String(value);
      countEl.classList.toggle('is-zero', value === 0);
    }
  });

  const tree = els.feedTree;
  if (!tree) return;
  tree.innerHTML = '';
  const realFeeds = state.feeds.filter((feed) => !feed.builtin && feed.id !== READ_LATER_FEED_ID);
  const grouped = groupFeeds(realFeeds, state.folders);

  if (!realFeeds.length && !state.folders.length) {
    tree.appendChild(
      h(
        'div',
        { class: 'tree-empty' },
        iconSpan('rss', 16),
        h('span', { text: '还没有订阅。点击上方「添加订阅」，或从推荐订阅开始。' }),
      ),
    );
    return;
  }

  for (const folder of grouped.folders) {
    tree.appendChild(buildFolderRow(folder, counts, 'folder'));
    if (state.collapsedFolders.has(folder.id)) continue;
    const laterBucket = counts.laterByFolder?.[folder.id];
    if (!folder.feeds.length && !(laterBucket?.all > 0)) {
      tree.appendChild(h('div', { class: 'tree-hint', text: '这个分组还没有订阅' }));
    } else {
      for (const feed of folder.feeds) tree.appendChild(buildFeedRow(feed, counts));
    }
    if (laterBucket?.all > 0) tree.appendChild(buildLaterGroupRow(folder.id, counts));
  }

  const uncategorizedLater = counts.laterByFolder?.[UNCATEGORIZED_ID];
  if (grouped.uncategorized.length || uncategorizedLater?.all > 0) {
    tree.appendChild(
      buildFolderRow({ id: UNCATEGORIZED_ID, name: UNCATEGORIZED_LABEL }, counts, 'uncategorized'),
    );
    if (!state.collapsedFolders.has(UNCATEGORIZED_ID)) {
      for (const feed of grouped.uncategorized) tree.appendChild(buildFeedRow(feed, counts));
      if (uncategorizedLater?.all > 0) tree.appendChild(buildLaterGroupRow(UNCATEGORIZED_ID, counts));
    }
  }
}

function loadCollapsedFolders() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
    if (Array.isArray(raw)) state.collapsedFolders = new Set(raw.filter((item) => typeof item === 'string'));
  } catch {
    state.collapsedFolders = new Set();
  }
}

function persistCollapsedFolders() {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...state.collapsedFolders]));
  } catch {
    // 忽略存储限制
  }
}

function toggleFolderCollapse(folderId) {
  closeRowMenu();
  if (state.collapsedFolders.has(folderId)) state.collapsedFolders.delete(folderId);
  else state.collapsedFolders.add(folderId);
  persistCollapsedFolders();
  renderSidebar();
  const caret = els.feedTree?.querySelector(`[data-folder-toggle="${folderId}"]`);
  if (caret instanceof HTMLElement) caret.focus({ preventScroll: true });
}

/* ========================================================================== */
/* 文章列表渲染                                                                */
/* ========================================================================== */

function updateSortButton() {
  const isOldest = state.sort === 'oldest';
  if (els.sortLabel) els.sortLabel.textContent = isOldest ? '最早' : '最新';
  if (els.sortBtn) {
    els.sortBtn.title = isOldest ? '排序：最早优先（点击切换为最新优先）' : '排序：最新优先（点击切换为最早优先）';
    els.sortBtn.setAttribute('aria-label', `切换排序方式（当前：${isOldest ? '最早优先' : '最新优先'}）`);
  }
  if (els.settingSort && document.activeElement !== els.settingSort) {
    els.settingSort.value = isOldest ? 'oldest' : 'newest';
  }
}

function buildThumb(article) {
  const wrap = h('div', { class: 'item-thumb', 'aria-hidden': 'true' });
  const img = h('img', {
    src: article.image,
    alt: '',
    loading: 'lazy',
    decoding: 'async',
    referrerpolicy: 'no-referrer',
  });
  img.addEventListener('error', () => wrap.remove(), { once: true });
  wrap.appendChild(img);
  return wrap;
}

function buildArticleItem(article, feedMap) {
  const feed = feedMap.get(article.feedId);
  const isReadLater = article.feedId === READ_LATER_FEED_ID;
  const baseFeedTitle = feed?.title || (isReadLater ? READ_LATER_TITLE : '未知订阅');
  // 稍后阅读在列表中同时展示所属分组，方便按分组浏览
  const feedTitle = isReadLater
    ? `${baseFeedTitle} · ${getReadLaterGroupName(article, state.folders)}`
    : baseFeedTitle;
  const selected = state.selectedArticleId === article.id;
  const read = Boolean(article.read);
  const starred = Boolean(article.starred);
  const rel = formatRelativeTime(article.publishedAt) || '';
  const summary = normalizeWhitespace(article.summary || stripHtml(article.contentHtml || '')) || '';
  const minutes = Number(article.readingTime) || estimateReadingTime(article.contentText || article.summary || '');
  const hasImage = Boolean(article.image && isHttpUrl(article.image));

  return h(
    'article',
    {
      class: `article-item ${read ? 'is-read' : 'is-unread'}${selected ? ' is-selected' : ''}`,
      'data-testid': 'article-item',
      'data-article-id': article.id,
      role: 'button',
      tabindex: '0',
      'aria-current': selected ? 'true' : null,
      'aria-label': `${read ? '已读' : '未读'}：${article.title || '无标题'}，来自 ${feedTitle}`,
    },
    h(
      'div',
      { class: 'item-body' },
      h(
        'div',
        { class: 'item-top' },
        h('span', { class: 'unread-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'item-feed', text: feedTitle, title: feedTitle }),
        rel ? h('span', { class: 'item-dot-sep', 'aria-hidden': 'true', text: '·' }) : null,
        rel
          ? h('span', {
              class: 'item-time',
              text: rel,
              title: article.publishedAt ? formatDateTime(article.publishedAt) : '',
            })
          : null,
        starred
          ? h('span', { class: 'item-star', title: '已收藏', html: icon('star', { size: 13 }) })
          : null,
      ),
      h('h3', { class: 'item-title', text: article.title || '(无标题)' }),
      summary ? h('p', { class: 'item-summary', text: summary }) : null,
      h('div', { class: 'item-foot' }, h('span', { class: 'item-reading', text: formatReadingTime(minutes) })),
    ),
    hasImage ? buildThumb(article) : null,
  );
}

function renderListEmpty(query) {
  const box = els.listEmpty;
  if (!box) return;
  box.innerHTML = '';
  let iconName = 'inbox';
  let title = '';
  let hint = '';
  let actions = [];
  const isReadLaterScope = state.view === 'read_later' && !state.feedId && !state.folderId && !query;

  if (!state.feeds.length && !isReadLaterScope) {
    iconName = 'rss';
    title = '从第一个订阅开始';
    hint = '添加一个 RSS 订阅，或者导入已有的 OPML 文件。新文章会安静地出现在这里，等你有空时慢慢读。';
    actions = [
      {
        label: '添加订阅',
        testid: 'list-empty-add',
        kind: 'primary',
        icon: 'plus',
        onClick: () => openAddModal({ trigger: box }),
      },
      {
        label: '导入 OPML',
        testid: 'list-empty-import',
        kind: 'secondary',
        icon: 'upload',
        onClick: () => triggerImport(),
      },
    ];
  } else if (query) {
    iconName = 'search';
    title = '没有找到匹配的文章';
    hint = `没有与「${query}」匹配的文章，换个关键词，或者清除搜索看看全部内容。`;
    actions = [
      {
        label: '清除搜索',
        testid: 'list-empty-clear',
        kind: 'secondary',
        icon: 'x',
        onClick: () => clearSearch({ focus: true }),
      },
    ];
  } else {
    const meta = VIEW_META[state.view] || VIEW_META.all;
    iconName =
      state.view === 'unread'
        ? 'check-check'
        : state.view === 'starred'
          ? 'star'
          : state.view === 'read'
            ? 'book-open'
            : state.view === 'read_later'
              ? 'bookmark'
              : 'inbox';
    title = meta.emptyTitle;
    hint = meta.emptyHint;
    if (state.view === 'all') {
      actions = [
        {
          label: '刷新订阅',
          testid: 'list-empty-refresh',
          kind: 'primary',
          icon: 'refresh',
          onClick: () => refreshAll(),
        },
        {
          label: '添加订阅',
          testid: 'list-empty-add',
          kind: 'secondary',
          icon: 'plus',
          onClick: () => openAddModal({ trigger: box }),
        },
      ];
    } else if (state.view === 'read_later') {
      actions = state.feeds.length
        ? [
            {
              label: '查看全部文章',
              testid: 'list-empty-all',
              kind: 'secondary',
              icon: 'layers',
              onClick: () => selectView('all'),
            },
          ]
        : [
            {
              label: '添加订阅',
              testid: 'list-empty-add',
              kind: 'secondary',
              icon: 'plus',
              onClick: () => openAddModal({ trigger: box }),
            },
          ];
    } else {
      actions = [
        {
          label: '查看全部文章',
          testid: 'list-empty-all',
          kind: 'secondary',
          icon: 'layers',
          onClick: () => selectView('all'),
        },
      ];
    }
  }

  box.appendChild(h('div', { class: 'list-empty-art', html: icon(iconName, { size: 26 }) }));
  box.appendChild(h('h3', { class: 'list-empty-title', text: title }));
  box.appendChild(h('p', { class: 'list-empty-hint', text: hint }));
  if (actions.length) {
    const row = h('div', { class: 'list-empty-actions' });
    for (const action of actions) {
      const btn = h('button', {
        type: 'button',
        class: `btn ${action.kind === 'primary' ? 'btn-primary' : 'btn-secondary'} btn-sm`,
        'data-testid': action.testid,
      });
      btn.appendChild(iconSpan(action.icon, 15));
      btn.appendChild(h('span', { text: action.label }));
      btn.addEventListener('click', () => {
        Promise.resolve()
          .then(() => action.onClick())
          .catch((error) => toast(error?.message || '操作失败，请稍后重试', 'error'));
      });
      row.appendChild(btn);
    }
    box.appendChild(row);
  }
}

function renderList() {
  const list = getList();
  const scope = getScopeInfo();
  const query = normalizeWhitespace(state.query);
  const unreadInList = list.filter((article) => !article.read).length;

  if (els.listTitle) els.listTitle.textContent = scope.title;

  let meta = '';
  if (!state.feeds.length) meta = '还没有订阅';
  else if (query && !list.length) meta = '没有找到匹配的文章';
  else {
    meta = `共 ${list.length} 篇`;
    if (unreadInList > 0) meta += ` · ${unreadInList} 篇未读`;
    else if (list.length) meta += ' · 已全部读完';
    if (query) meta += ` · 搜索「${truncate(query, 18)}」`;
  }
  if (els.listMeta) els.listMeta.textContent = meta;

  const canMarkAll = unreadInList > 0;
  if (els.markAllReadBtn) {
    els.markAllReadBtn.disabled = !canMarkAll;
    els.markAllReadBtn.title = canMarkAll ? `将当前列表的 ${unreadInList} 篇未读标为已读` : '当前列表没有未读文章';
    els.markAllReadBtn.setAttribute(
      'aria-label',
      canMarkAll ? `全部标为已读（${unreadInList} 篇）` : '全部标为已读',
    );
  }

  updateSortButton();

  if (els.searchClear) els.searchClear.hidden = !els.searchInput || els.searchInput.value.length === 0;

  const prevScroll = els.listBody ? els.listBody.scrollTop : 0;
  if (els.articleList) {
    els.articleList.innerHTML = '';
    const feedMap = new Map(state.feeds.map((feed) => [feed.id, feed]));
    for (const article of list) els.articleList.appendChild(buildArticleItem(article, feedMap));
  }

  if (els.listEmpty) {
    if (list.length === 0) {
      els.listEmpty.hidden = false;
      renderListEmpty(query);
    } else {
      els.listEmpty.hidden = true;
      els.listEmpty.innerHTML = '';
    }
  }

  if (els.listBody) els.listBody.scrollTop = prevScroll;
  syncSuggestions();
}

/* ========================================================================== */
/* 阅读区渲染                                                                  */
/* ========================================================================== */

function computeContentKey(article) {
  return [
    article.id,
    state.fullTextMode,
    Number(article.fullContentFetchedAt) || 0,
    (article.fullContentHtml || '').length,
    (article.contentHtml || '').length,
  ].join('|');
}

/**
 * 在净化后的 DOM 上做代码高亮。
 * 语言提示来自订阅源 / 全文页的 language-* / lang-* class（由 sanitize 白名单保留），
 * 没有提示时交给 highlight.js 自动识别；识别置信度过低则保持纯文本，避免误着色。
 */
function highlightCodeBlocks(container) {
  const blocks = container.querySelectorAll('pre > code');
  for (const code of blocks) {
    const pre = code.parentElement;
    const rawText = code.textContent || '';
    if (!rawText.trim()) continue;

    const hintedText = `${code.className || ''} ${pre?.className || ''}`;
    const hintMatch = /(?:language|lang)-([a-z0-9_+#.-]+)/i.exec(hintedText);
    const hinted = hintMatch ? hintMatch[1].toLowerCase() : '';
    const knownHint = hinted && hljs.getLanguage(hinted) ? hinted : '';
    // 超长且没有语言提示的代码块跳过自动识别，避免卡顿
    if (!knownHint && rawText.length > 20000) continue;

    try {
      hljs.highlightElement(code);
      const detected = code.result?.language || knownHint || '';
      const relevance = Number(code.result?.relevance) || 0;
      if (!knownHint && (!detected || relevance <= 0)) {
        // 自动识别不可靠：恢复纯文本，不强行着色
        code.textContent = rawText;
        code.classList.remove('hljs');
        for (const cls of Array.from(code.classList)) {
          if (/^language-/i.test(cls)) code.classList.remove(cls);
        }
        if (pre) {
          pre.classList.remove('has-lang');
          delete pre.dataset.lang;
        }
        continue;
      }
      if (pre) {
        pre.classList.add('has-lang');
        if (detected) pre.dataset.lang = detected;
      }
    } catch {
      // 高亮失败时保留纯文本代码，不影响阅读
    }
  }
}

function postProcessArticleContent(container) {
  highlightCodeBlocks(container);
  container.querySelectorAll('img').forEach((img) => {
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.addEventListener(
      'error',
      () => {
        img.hidden = true;
      },
      { once: true },
    );
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
      img.hidden = true;
    }
  });
  container.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (!/^(https?:|mailto:)/i.test(href)) {
      a.removeAttribute('href');
      return;
    }
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer nofollow');
  });
  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement && table.parentElement.classList.contains('table-scroll')) return;
    const wrap = h('div', {
      class: 'table-scroll',
      tabindex: '0',
      role: 'region',
      'aria-label': '表格（可横向滚动）',
    });
    if (table.parentNode) {
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    }
  });
}

function renderArticleContent(article, { force = false } = {}) {
  if (!els.articleContent) return;
  const key = computeContentKey(article);
  const sameArticle = state.lastRenderedArticleId === article.id;
  if (!force && sameArticle && state.lastContentKey === key) return;

  const scrollEl = els.readerScroll;
  const prevScroll = scrollEl ? scrollEl.scrollTop : 0;
  const isFull = state.fullTextMode === 'full' && Boolean(article.fullContentHtml);

  let rawHtml = isFull ? article.fullContentHtml : article.contentHtml || '';
  if (!rawHtml) {
    const summary = normalizeWhitespace(article.summary || article.contentText || '');
    rawHtml = summary ? `<p>${escapeHtml(summary)}</p>` : '';
  }

  let safe = '';
  if (rawHtml) {
    try {
      const baseUrl = article.link || getFeedById(article.feedId)?.siteUrl || '';
      safe = sanitizeArticleHtml(rawHtml, { baseUrl });
    } catch {
      safe = '';
    }
  }

  const container = els.articleContent;
  container.innerHTML = safe;

  const hasVisual = Boolean(container.querySelector('img, video, audio, table, hr'));
  if (!container.textContent.trim() && !hasVisual) {
    container.innerHTML = '';
    container.appendChild(
      h('p', {
        class: 'article-empty-note',
        text: '这篇文章没有可显示的正文内容。可以点击右上角的「原文」查看完整页面。',
      }),
    );
  } else {
    postProcessArticleContent(container);
  }

  state.lastRenderedArticleId = article.id;
  state.lastContentKey = key;

  if (sameArticle && scrollEl) scrollEl.scrollTop = prevScroll;
}

function renderFulltextNotice(article) {
  const notice = els.fulltextNotice;
  if (!notice) return;
  if (!article) {
    notice.hidden = true;
    notice.className = 'fulltext-notice';
    notice.innerHTML = '';
    return;
  }
  const hasFull = Boolean(article.fullContentHtml);
  const errorText = state.fullTextError || article.fullContentError || '';
  let mode = null;
  if (state.fullTextLoading) mode = 'loading';
  else if (errorText && !hasFull) mode = 'error';

  if (!mode) {
    notice.hidden = true;
    notice.className = 'fulltext-notice';
    notice.innerHTML = '';
    return;
  }

  notice.hidden = false;
  notice.className = `fulltext-notice is-${mode}`;
  notice.innerHTML = '';

  if (mode === 'loading') {
    notice.appendChild(iconSpan('loader', 15, 1.9, 'notice-ico sg-spin'));
    notice.appendChild(
      h(
        'div',
        { class: 'notice-body' },
        h('span', { text: '正在提取全文…' }),
        h('span', { class: 'notice-detail', text: '正在读取原文页面，稍等片刻。' }),
      ),
    );
    return;
  }

  notice.appendChild(iconSpan('alert-circle', 15, 1.9, 'notice-ico'));
  notice.appendChild(
    h(
      'div',
      { class: 'notice-body' },
      h('span', { text: '暂时没能提取全文，已为你保留订阅源内容。' }),
      h('span', { class: 'notice-detail', text: errorText }),
    ),
  );
  const retry = h('button', {
    type: 'button',
    class: 'notice-action',
    'data-testid': 'fulltext-retry',
    title: '重新提取全文',
  });
  retry.appendChild(iconSpan('refresh', 12));
  retry.appendChild(h('span', { text: '重试' }));
  retry.addEventListener('click', () => {
    const current = getSelectedArticle();
    if (current) extractFullText(current.id, { auto: false });
  });
  notice.appendChild(retry);
}

function updateFulltextButton(article) {
  if (!els.fulltextBtn) return;
  const hasFull = Boolean(article.fullContentHtml);
  const hasLink = isHttpUrl(article.link);
  const loading = state.fullTextLoading || fullTextRequests.has(article.id);
  els.fulltextBtn.disabled = loading || !hasLink;
  els.fulltextBtn.classList.toggle('is-active', state.fullTextMode === 'full' && hasFull);
  els.fulltextBtn.setAttribute('aria-busy', loading ? 'true' : 'false');

  let label = '提取全文';
  let iconName = 'sparkles';
  let title = '从原文页面提取全文';
  if (loading) {
    label = '正在提取全文…';
    iconName = 'loader';
    title = '正在提取全文…';
  } else if (hasFull) {
    if (state.fullTextMode === 'full') {
      label = '查看摘要';
      iconName = 'file-text';
      title = '切换回订阅源摘要';
    } else {
      label = '查看全文';
      iconName = 'sparkles';
      title = '切换到已提取的全文';
    }
  } else if (state.fullTextError || article.fullContentError) {
    label = '重新提取';
    iconName = 'refresh';
    title = '重新提取全文';
  } else if (!hasLink) {
    title = '这篇文章没有可用的原文链接';
  }

  if (els.fulltextLabel) els.fulltextLabel.textContent = label;
  if (els.fulltextIcon) {
    els.fulltextIcon.innerHTML = icon(iconName, { size: 16 });
    els.fulltextIcon.classList.toggle('sg-spin', loading);
  }
  els.fulltextBtn.title = title;
  els.fulltextBtn.setAttribute('aria-label', title);
}

function renderReader() {
  const article = getSelectedArticle();
  const hasFeeds = state.feeds.length > 0;
  const showOnboarding = state.ready && !hasFeeds;
  const showEmpty = state.ready && hasFeeds && !article;

  if (els.onboarding) els.onboarding.hidden = !showOnboarding;
  if (els.readerEmpty) els.readerEmpty.hidden = !showEmpty;
  if (els.articleView) els.articleView.hidden = !article;

  const articleTools = [
    els.starBtn,
    els.readToggleBtn,
    els.fulltextBtn,
    els.removeLaterBtn,
    els.openOriginal,
  ];
  for (const btn of articleTools) {
    if (btn) btn.hidden = !article;
  }

  if (!article) {
    if (els.fulltextNotice) {
      els.fulltextNotice.hidden = true;
      els.fulltextNotice.innerHTML = '';
    }
    state.lastRenderedArticleId = null;
    state.lastContentKey = '';
    syncSuggestions();
    return;
  }

  const feed = getFeedById(article.feedId);
  const isReadLater = article.feedId === READ_LATER_FEED_ID;
  const feedTitle = isReadLater
    ? `${feed?.title || READ_LATER_TITLE} · ${getReadLaterGroupName(article, state.folders)}`
    : feed?.title || '未知订阅';
  const feedColor = feed?.color || colorForString(feed?.title || feed?.id || article.feedId || 'feed');
  const isFull = state.fullTextMode === 'full' && Boolean(article.fullContentHtml);

  // 稍后阅读文章才显示“移除”按钮
  if (els.removeLaterBtn) els.removeLaterBtn.hidden = !isReadLater;

  // 订阅名
  if (els.articleFeed) {
    els.articleFeed.innerHTML = '';
    els.articleFeed.appendChild(h('span', { class: 'feed-dot', style: { '--feed-color': feedColor } }));
    els.articleFeed.appendChild(h('span', { text: feedTitle }));
    els.articleFeed.dataset.feedId = article.feedId || '';
  }

  // 标题
  if (els.articleTitle) els.articleTitle.textContent = article.title || '(无标题)';

  // 作者
  const author = normalizeWhitespace(article.author || (isFull ? article.fullContentByline || '' : ''));
  if (els.articleAuthor) {
    els.articleAuthor.hidden = !author;
    els.articleAuthor.textContent = author;
  }

  // 日期
  if (els.articleDate) {
    els.articleDate.textContent = formatFullDate(article.publishedAt) || '';
    els.articleDate.title = article.publishedAt ? formatDateTime(article.publishedAt) : '';
  }

  // 阅读时长
  const minutes =
    isFull && article.fullContentText
      ? estimateReadingTime(article.fullContentText)
      : Number(article.readingTime) || estimateReadingTime(article.contentText || article.summary || '');
  if (els.articleReadingTime) els.articleReadingTime.textContent = formatReadingTime(minutes);

  // 全文标记
  if (els.articleFulltextBadge) els.articleFulltextBadge.hidden = !isFull;

  // 收藏
  const starred = Boolean(article.starred);
  if (els.starBtn) {
    els.starBtn.classList.toggle('is-active', starred);
    els.starBtn.setAttribute('aria-pressed', starred ? 'true' : 'false');
    els.starBtn.title = starred ? '取消收藏 (S)' : '收藏 (S)';
    els.starBtn.setAttribute('aria-label', starred ? '取消收藏' : '收藏文章');
  }
  if (els.starLabel) els.starLabel.textContent = starred ? '已收藏' : '收藏';

  // 已读 / 未读
  const read = Boolean(article.read);
  if (els.readToggleLabel) els.readToggleLabel.textContent = read ? '标为未读' : '标为已读';
  if (els.readToggleBtn) {
    els.readToggleBtn.dataset.read = read ? 'true' : 'false';
    els.readToggleBtn.title = read ? '标为未读 (M)' : '标为已读 (M)';
    els.readToggleBtn.setAttribute('aria-label', read ? '标为未读' : '标为已读');
  }

  // 全文按钮
  updateFulltextButton(article);

  // 原文按钮
  if (els.openOriginal) {
    const hasLink = isHttpUrl(article.link);
    els.openOriginal.disabled = !hasLink;
    els.openOriginal.title = hasLink ? '打开原文 (O)' : '这篇文章没有原文链接';
    els.openOriginal.setAttribute('aria-label', hasLink ? '打开原文' : '这篇文章没有原文链接');
  }

  renderFulltextNotice(article);
  renderArticleContent(article);
  syncSuggestions();
}

function renderAll() {
  renderSidebar();
  renderList();
  renderReader();
  updateRefreshUi();
  updateSortButton();
  syncSuggestions();
}

/* ========================================================================== */
/* 刷新状态                                                                    */
/* ========================================================================== */

function updateRefreshUi() {
  const busy = state.refreshing || state.manualRefreshing;
  if (els.refreshBtn) {
    els.refreshBtn.disabled = busy;
    els.refreshBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    els.refreshBtn.title = busy ? '正在刷新订阅…' : '刷新全部订阅 (R)';
    els.refreshBtn.setAttribute('aria-label', busy ? '正在刷新订阅' : '刷新全部订阅');
  }
  if (els.refreshIcon) els.refreshIcon.classList.toggle('sg-spin', busy);

  if (!els.refreshStatus) return;
  els.refreshStatus.classList.toggle('is-refreshing', busy);
  if (els.refreshStatusIcon) {
    els.refreshStatusIcon.innerHTML = icon(busy ? 'loader' : 'clock', { size: 13 });
    els.refreshStatusIcon.classList.toggle('sg-spin', busy);
  }
  if (els.refreshStatusText) {
    if (busy) {
      els.refreshStatusText.textContent = '正在更新订阅…';
      els.refreshStatus.title = '正在刷新全部订阅';
    } else if (state.lastRefreshAt) {
      const rel = formatRelativeTime(state.lastRefreshAt);
      els.refreshStatusText.textContent = rel === '刚刚' ? '刚刚更新' : `${rel}更新`;
      els.refreshStatus.title = `上次更新：${formatDateTime(state.lastRefreshAt)}`;
    } else {
      els.refreshStatusText.textContent = '尚未更新';
      els.refreshStatus.title = '还没有刷新过订阅';
    }
  }
}

/* ========================================================================== */
/* 选择与阅读操作                                                              */
/* ========================================================================== */

function closeSidebarDrawer() {
  els.app.classList.remove('sidebar-open');
}

function openSidebarDrawer() {
  els.app.classList.add('sidebar-open');
}

function exitReadingView() {
  els.app.classList.remove('is-reading');
  if (state.selectedArticleId) scrollSelectedIntoView();
}

function resetSelection() {
  state.selectedArticleId = null;
  state.fullTextMode = 'feed';
  state.fullTextLoading = false;
  state.fullTextError = '';
  state.lastRenderedArticleId = null;
  state.lastContentKey = '';
  els.app.classList.remove('is-reading');
}

function scrollSelectedIntoView() {
  if (!state.selectedArticleId || !els.articleList) return;
  const safeId = String(state.selectedArticleId).replace(/["\\]/g, '\\$&');
  const node = els.articleList.querySelector(`[data-article-id="${safeId}"]`);
  if (node instanceof HTMLElement) {
    try {
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch {
      // 忽略滚动失败
    }
  }
}

/**
 * 文章因收藏/已读/批量操作而从当前列表消失后，决定阅读区显示什么。
 *  - 原位置相邻文章：自动选中，但不再自动标已读（autoSelect=true）
 *  - 列表已空：清空阅读区
 */
function reconcileAfterMembershipChange(articleId, oldList, oldIndex) {
  const newList = getList();
  if (newList.some((article) => article.id === articleId)) return false;
  if (state.selectedArticleId !== articleId) return false;

  if (newList.length) {
    const index = Math.min(Math.max(oldIndex, 0), newList.length - 1);
    const next = newList[index] || newList[0];
    state.selectedArticleId = next.id;
    state.fullTextMode = next.fullContentHtml ? 'full' : 'feed';
    state.fullTextError = '';
    state.fullTextLoading = fullTextRequests.has(next.id);
    state.lastRenderedArticleId = null;
    state.lastContentKey = '';
    if (els.readerScroll) els.readerScroll.scrollTop = 0;
    return true;
  }

  resetSelection();
  return true;
}

function applyScopeChange({ closeSidebar = false } = {}) {
  const list = getList();
  if (state.selectedArticleId && !list.some((article) => article.id === state.selectedArticleId)) {
    resetSelection();
  }
  if (closeSidebar) closeSidebarDrawer();
  renderAll();
  if (els.listBody) els.listBody.scrollTop = 0;
  if (state.selectedArticleId) scrollSelectedIntoView();
}

function selectView(view) {
  if (!VIEW_META[view]) return;
  closeRowMenu();
  state.view = view;
  state.feedId = null;
  state.folderId = null;
  state.laterFolderId = null;
  applyScopeChange({ closeSidebar: true });
}

function selectFeed(feedId) {
  if (!getFeedById(feedId)) return;
  closeRowMenu();
  state.feedId = feedId;
  state.folderId = null;
  state.laterFolderId = null;
  state.view = 'all';
  applyScopeChange({ closeSidebar: true });
}

function selectFolder(folderId) {
  if (folderId !== UNCATEGORIZED_ID && !getFolderById(folderId)) return;
  closeRowMenu();
  state.folderId = folderId;
  state.feedId = null;
  state.laterFolderId = null;
  state.view = 'all';
  applyScopeChange({ closeSidebar: true });
}

/** 打开“稍后阅读”全部，或侧栏分组下的「稍后阅读」行（仅该分组的保存页）。 */
function selectLater(folderId = null) {
  if (folderId && folderId !== UNCATEGORIZED_ID && !getFolderById(folderId)) return;
  closeRowMenu();
  state.view = 'read_later';
  state.feedId = null;
  state.folderId = null;
  state.laterFolderId = folderId || null;
  applyScopeChange({ closeSidebar: true });
}

async function selectArticle(id, { markRead = true, scroll = true, openReading = true } = {}) {
  try {
    const article = getArticleById(id);
    if (!article) return;
    closeRowMenu();
    state.selectedArticleId = id;
    state.fullTextMode = article.fullContentHtml ? 'full' : 'feed';
    state.fullTextError = '';
    state.fullTextLoading = fullTextRequests.has(id);
    if (openReading) els.app.classList.add('is-reading');
    closeSidebarDrawer();

    if (markRead && state.settings.markReadOnOpen && !article.read) {
      try {
        const updated = await updateArticle(id, { read: 1, readAt: Date.now() });
        applyArticleUpdate(updated);
        syncBadge();
      } catch (error) {
        toast(`标记已读失败：${error?.message || '请稍后重试'}`, 'error');
      }
    }
    // 等待数据库期间用户可能已切换文章
    if (state.selectedArticleId !== id) return;

    const current = getArticleById(id) || article;
    if (current.fullContentHtml && state.fullTextMode !== 'full' && !state.fullTextLoading) {
      // 保持订阅源正文模式（若有缓存由用户决定是否切换）；此处不做强制切换
    }
    renderAll();
    if (scroll) {
      if (els.readerScroll) els.readerScroll.scrollTop = 0;
      scrollSelectedIntoView();
    }
    maybeAutoFullText(getSelectedArticle());
  } catch (error) {
    toast(`打开文章失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function toggleRead() {
  const article = getSelectedArticle();
  if (!article) {
    toast('先选择一篇文章', 'info');
    return;
  }
  const nextRead = article.read ? 0 : 1;
  const oldList = getList();
  const oldIndex = oldList.findIndex((item) => item.id === article.id);
  try {
    const updated = await updateArticle(
      article.id,
      nextRead ? { read: 1, readAt: Date.now() } : { read: 0, readAt: 0 },
    );
    applyArticleUpdate(updated);
    syncBadge();
    reconcileAfterMembershipChange(article.id, oldList, oldIndex);
    renderAll();
    if (state.selectedArticleId) scrollSelectedIntoView();
  } catch (error) {
    toast(`操作失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function toggleStar() {
  const article = getSelectedArticle();
  if (!article) {
    toast('先选择一篇文章', 'info');
    return;
  }
  const nextStarred = article.starred ? 0 : 1;
  const oldList = getList();
  const oldIndex = oldList.findIndex((item) => item.id === article.id);
  try {
    const updated = await updateArticle(article.id, { starred: nextStarred });
    applyArticleUpdate(updated);
    syncBadge();
    reconcileAfterMembershipChange(article.id, oldList, oldIndex);
    renderAll();
    if (state.selectedArticleId) scrollSelectedIntoView();
    toast(nextStarred ? '已收藏' : '已取消收藏', 'success');
  } catch (error) {
    toast(`收藏失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function markAllRead() {
  const list = getList();
  const unread = list.filter((article) => !article.read);
  if (!unread.length) {
    toast('当前列表没有未读文章', 'info');
    return;
  }
  const ids = unread.map((article) => article.id);
  const oldList = list;
  const oldIndex = list.findIndex((article) => article.id === state.selectedArticleId);
  try {
    const now = Date.now();
    const count = await bulkUpdateArticles(ids, { read: 1, readAt: now });
    const idSet = new Set(ids);
    state.articles = state.articles.map((article) =>
      idSet.has(article.id) ? { ...article, read: 1, readAt: now } : article,
    );
    syncBadge();
    if (state.selectedArticleId && idSet.has(state.selectedArticleId)) {
      reconcileAfterMembershipChange(state.selectedArticleId, oldList, oldIndex);
    }
    renderAll();
    if (state.selectedArticleId) scrollSelectedIntoView();

    const doneCount = Number(count) || ids.length;
    toast(`已将 ${doneCount} 篇标为已读`, 'success', {
      action: {
        label: '撤销',
        onClick: async () => {
          try {
            const undone = await bulkUpdateArticles(ids, { read: 0, readAt: 0 });
            const restoreSet = new Set(ids);
            state.articles = state.articles.map((article) =>
              restoreSet.has(article.id) ? { ...article, read: 0, readAt: 0 } : article,
            );
            syncBadge();
            renderAll();
            toast(`已撤销，${Number(undone) || ids.length} 篇恢复为未读`, 'info');
          } catch (error) {
            toast(`撤销失败：${error?.message || '请稍后重试'}`, 'error');
          }
        },
      },
    });
  } catch (error) {
    toast(`操作失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function toggleSort() {
  state.sort = state.sort === 'newest' ? 'oldest' : 'newest';
  state.settings.sortOrder = state.sort;
  updateSortButton();
  renderList();
  if (els.listBody) els.listBody.scrollTop = 0;
  try {
    await saveSettings({ sortOrder: state.sort });
  } catch (error) {
    toast(`排序保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

function openOriginal() {
  const article = getSelectedArticle();
  if (!article) {
    toast('先选择一篇文章', 'info');
    return;
  }
  if (!isHttpUrl(article.link)) {
    toast('这篇文章没有可打开的原文链接', 'error');
    return;
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      Promise.resolve(chrome.tabs.create({ url: article.link })).catch(() => {
        toast('无法打开原文链接，请稍后重试', 'error');
      });
    } else {
      window.open(article.link, '_blank', 'noopener,noreferrer');
    }
  } catch {
    toast('无法打开原文链接，请稍后重试', 'error');
  }
}

function openRemoveLaterConfirm() {
  const article = getSelectedArticle();
  if (!article || article.feedId !== READ_LATER_FEED_ID) return;
  const title = article.title || '这篇文章';
  openConfirm({
    title: '移除稍后阅读',
    message: `将从稍后阅读中移除《${title}》，并删除已保存的正文。原文网页不会受影响。`,
    okLabel: '移除',
    danger: true,
    onConfirm: async () => {
      const oldList = getList();
      const index = oldList.findIndex((item) => item.id === article.id);
      const neighbor = oldList[index + 1] || oldList[index - 1] || null;
      const wasSelected = state.selectedArticleId === article.id;
      const wasInReading = els.app.classList.contains('is-reading');
      await sendToBackground(MSG.REMOVE_READ_LATER, { articleId: article.id });
      // 后台广播可能已触发 reloadData 并重置选中；这里以移除前的选中状态为准
      if (wasSelected) {
        if (state.selectedArticleId === article.id) resetSelection();
        await reloadData();
        renderAll();
        if (els.listBody) els.listBody.scrollTop = 0;
        if (neighbor && getArticleById(neighbor.id) && wasInReading) {
          await selectArticle(neighbor.id, { markRead: false });
        }
      } else {
        await reloadData();
        renderAll();
      }
      syncBadge();
      toast('已从稍后阅读移除', 'success');
    },
  });
}

/* ========================================================================== */
/* 全文提取                                                                    */
/* ========================================================================== */

function maybeAutoFullText(article) {
  if (!article) return;
  if (!state.settings.autoFetchFullText) return;
  if (article.fullContentHtml) return;
  if (fullTextRequests.has(article.id)) return;
  if (state.autoTried.has(article.id)) return;
  if (article.fullContentError) return;
  if (!isHttpUrl(article.link)) return;
  const text = String(article.contentText || article.summary || '');
  if (text.length >= FULLTEXT_MIN_LENGTH) return;
  state.autoTried.add(article.id);
  extractFullText(article.id, { auto: true });
}

async function extractFullText(articleId, { auto = false } = {}) {
  const article = getArticleById(articleId);
  if (!article) return;
  if (fullTextRequests.has(articleId)) return;
  if (!isHttpUrl(article.link)) {
    if (!auto) toast('这篇文章没有可用的原文链接，无法提取全文', 'error');
    return;
  }

  fullTextRequests.add(articleId);
  state.autoTried.add(articleId);

  if (state.selectedArticleId === articleId) {
    state.fullTextLoading = true;
    state.fullTextError = '';
    renderReader();
  }

  try {
    const result = await fetchFullText(article.link);
    const patch = {
      fullContentHtml: result?.contentHtml || '',
      fullContentText: result?.contentText || '',
      fullContentTitle: result?.title || '',
      fullContentByline: result?.byline || '',
      fullContentFetchedAt: Number(result?.fetchedAt) || Date.now(),
      fullContentError: '',
    };
    if (!patch.fullContentHtml) throw new Error('没有提取到可读的正文，可能页面需要登录或由脚本渲染');

    let updated = null;
    try {
      updated = await updateArticle(articleId, patch);
    } catch {
      updated = null;
    }
    if (updated) applyArticleUpdate(updated);
    fullTextRequests.delete(articleId);

    if (state.selectedArticleId === articleId) {
      state.fullTextLoading = false;
      state.fullTextError = '';
      state.fullTextMode = 'full';
      if (!updated) {
        // DB 写入失败时用内存兜底，保证本次阅读可用
        const current = getArticleById(articleId) || article;
        applyArticleUpdate({ ...current, ...patch });
      }
      renderAll();
      if (!auto) toast('已提取全文', 'success');
    } else {
      renderList();
    }
  } catch (error) {
    const message = error?.message || '全文提取失败，请稍后重试';
    fullTextRequests.delete(articleId);

    let updated = null;
    try {
      updated = await updateArticle(articleId, { fullContentError: message });
    } catch {
      updated = null;
    }
    if (updated) applyArticleUpdate(updated);

    if (state.selectedArticleId === articleId) {
      state.fullTextLoading = false;
      state.fullTextError = message;
      state.fullTextMode = 'feed';
      renderAll();
      if (!auto) toast(message, 'error');
    } else {
      renderList();
    }
  }
}

function handleFulltextClick() {
  const article = getSelectedArticle();
  if (!article) return;
  if (state.fullTextLoading || fullTextRequests.has(article.id)) return;
  if (article.fullContentHtml) {
    state.fullTextMode = state.fullTextMode === 'full' ? 'feed' : 'full';
    state.fullTextError = '';
    renderReader();
    return;
  }
  extractFullText(article.id, { auto: false });
}

/* ========================================================================== */
/* 数据加载与刷新                                                              */
/* ========================================================================== */

async function loadInitialData() {
  const [feeds, folders, articles, settings, lastRefreshAt, refreshState] = await Promise.all([
    getFeeds(),
    getFolders(),
    getAllArticles(),
    getSettings(),
    getMeta('lastRefreshAt'),
    sendToBackground(MSG.GET_REFRESH_STATE).catch(() => null),
  ]);
  state.feeds = withReadLaterFeed(feeds, articles);
  state.folders = folders;
  state.articles = articles;
  state.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  state.sort = state.settings.sortOrder === 'oldest' ? 'oldest' : 'newest';
  state.lastRefreshAt = Number(lastRefreshAt) || 0;
  state.refreshing = Boolean(refreshState?.refreshing);
  applyTheme(state.settings.theme || 'system');
  applyFontSize();
  applyShowImages();
  updateThemeToggle();
}

/** 重新读取 DB（保留当前视图、筛选、选中与滚动位置）。返回是否应用了本次结果。 */
async function reloadData() {
  const seq = ++dataSeq;
  const [feeds, folders, articles, lastRefreshAt] = await Promise.all([
    getFeeds(),
    getFolders(),
    getAllArticles(),
    getMeta('lastRefreshAt'),
  ]);
  if (seq !== dataSeq) return false;

  const previousSelected = state.selectedArticleId
    ? state.articles.find((article) => article.id === state.selectedArticleId) || null
    : null;

  state.feeds = withReadLaterFeed(feeds, articles);
  state.folders = folders;
  state.articles = articles;
  state.lastRefreshAt = Number(lastRefreshAt) || 0;

  if (state.feedId && state.feedId !== READ_LATER_FEED_ID && !feeds.some((feed) => feed.id === state.feedId)) {
    state.feedId = null;
  }
  if (state.folderId && state.folderId !== UNCATEGORIZED_ID && !folders.some((folder) => folder.id === state.folderId)) {
    state.folderId = null;
  }
  if (
    state.laterFolderId &&
    state.laterFolderId !== UNCATEGORIZED_ID &&
    !folders.some((folder) => folder.id === state.laterFolderId)
  ) {
    state.laterFolderId = null;
  }

  if (state.selectedArticleId) {
    const current = articles.find((article) => article.id === state.selectedArticleId);
    if (!current) {
      resetSelection();
    } else if (!current.fullContentHtml && state.fullTextMode === 'full') {
      state.fullTextMode = 'feed';
    } else if (
      current.fullContentHtml &&
      previousSelected &&
      !previousSelected.fullContentHtml &&
      state.fullTextMode === 'feed'
    ) {
      // popup 在后台补全稍后阅读正文后，当前打开的文章自动切到全文
      state.fullTextMode = 'full';
    }
  }
  return true;
}

async function refreshAll() {
  if (state.manualRefreshing) return;
  if (state.refreshing) {
    toast('正在刷新订阅，请稍候…', 'info');
    return;
  }
  if (!state.feeds.some((feed) => !feed.builtin)) {
    toast('还没有订阅，先添加一个吧', 'info');
    return;
  }
  state.manualRefreshing = true;
  state.lastRefreshToastAt = Date.now();
  updateRefreshUi();
  try {
    const result = await sendToBackground(MSG.REFRESH_ALL, { reason: 'manual' });
    state.lastRefreshToastAt = Date.now();
    await reloadData();
    renderAll();
    const added = Number(result?.added) || 0;
    const failed = Number(result?.failed) || 0;
    if (added > 0) toast(`已更新：新增 ${added} 篇`, 'success');
    if (failed > 0) toast(`有 ${failed} 个订阅源刷新失败，可在「管理订阅」中重试`, 'error');
    if (added === 0 && failed === 0) toast('已是最新，没有新文章', 'info');
  } catch (error) {
    state.lastRefreshToastAt = Date.now();
    toast(`刷新失败：${error?.message || '请稍后重试'}`, 'error');
  } finally {
    state.manualRefreshing = false;
    updateRefreshUi();
  }
}

async function refreshFeed(feedId) {
  const feed = getFeedById(feedId);
  if (!feed) {
    toast('订阅不存在或已被删除', 'error');
    return;
  }
  if (state.feedRefreshing.has(feedId)) return;
  state.feedRefreshing.add(feedId);
  state.lastRefreshToastAt = Date.now();
  renderSidebar();
  if (activeModal === 'manage-feeds') renderManageModal();
  try {
    const result = await sendToBackground(MSG.REFRESH_FEED, { feedId });
    state.lastRefreshToastAt = Date.now();
    await reloadData();
    renderAll();
    if (activeModal === 'manage-feeds') renderManageModal();
    const title = result?.title || feed.title || '订阅';
    const added = Number(result?.added) || 0;
    if (result?.error) {
      toast(`《${title}》刷新失败：${result.error}`, 'error');
    } else if (added > 0) {
      toast(`《${title}》已更新：新增 ${added} 篇`, 'success');
    } else {
      toast(`《${title}》已是最新`, 'info');
    }
  } catch (error) {
    state.lastRefreshToastAt = Date.now();
    toast(`刷新失败：${error?.message || '请稍后重试'}`, 'error');
    try {
      await reloadData();
      renderAll();
      if (activeModal === 'manage-feeds') renderManageModal();
    } catch {
      // 忽略二次读取失败
    }
  } finally {
    state.feedRefreshing.delete(feedId);
    renderSidebar();
    if (activeModal === 'manage-feeds') renderManageModal();
  }
}

function handleRefreshState(payload) {
  state.refreshing = Boolean(payload?.refreshing);
  updateRefreshUi();
  if (!state.refreshing) {
    getMeta('lastRefreshAt')
      .then((value) => {
        const ts = Number(value) || 0;
        if (ts && ts !== state.lastRefreshAt) {
          state.lastRefreshAt = ts;
          updateRefreshUi();
        }
      })
      .catch(() => {});
  }
}

async function handleDataChanged(payload) {
  try {
    const applied = await reloadData();
    if (!applied) return;
    renderAll();
    if (activeModal === 'manage-feeds') renderManageModal();
    if (activeModal === 'add-feed') {
      addState.folderOptionsKey = '';
      renderAddFolderOptions();
    }

    const reason = payload?.reason;
    if (reason === 'refresh') {
      const added = Number(payload?.summary?.added) || 0;
      const failed = Number(payload?.summary?.failed) || 0;
      const suppressed =
        state.manualRefreshing ||
        state.feedRefreshing.size > 0 ||
        Date.now() - state.lastRefreshToastAt < 3000;
      if (!suppressed) {
        if (added > 0) toast(`后台更新：新增 ${added} 篇文章`, 'success');
        else if (failed > 0) toast(`后台刷新有 ${failed} 个订阅源失败`, 'error');
      }
    }
  } catch {
    // 后台事件重载失败不影响当前界面
  }
}

function handleBackgroundEvent(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'refreshState') {
    handleRefreshState(message.payload || {});
  } else if (message.type === 'dataChanged') {
    handleDataChanged(message.payload || {}).catch(() => {});
  }
}

/* ========================================================================== */
/* 建议订阅                                                                    */
/* ========================================================================== */

function fillSuggestionGrid(container, active, onPick) {
  if (!container) return;
  if (!active) {
    if (container.dataset.filled === '1') {
      container.innerHTML = '';
      container.dataset.filled = '0';
    }
    return;
  }
  if (container.dataset.filled === '1') return;
  container.innerHTML = '';
  for (const suggestion of SUGGESTED_FEEDS) {
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'suggestion-item',
        'data-testid': 'suggestion-item',
        'data-suggestion-id': suggestion.id,
        title: `订阅 ${suggestion.title}`,
      },
      h(
        'span',
        { class: 'suggestion-top' },
        h('span', { class: 'suggestion-tag', text: suggestion.tag || '推荐' }),
        h('span', { class: 'suggestion-arrow', html: icon('arrow-up-right', { size: 14 }) }),
      ),
      h('span', { class: 'suggestion-name', text: suggestion.title }),
      h('span', { class: 'suggestion-desc', text: suggestion.description || '' }),
      h('span', { class: 'suggestion-host', text: getHostname(suggestion.url) }),
    );
    btn.addEventListener('click', () => onPick(suggestion, btn));
    container.appendChild(btn);
  }
  container.dataset.filled = '1';
}

/**
 * 推荐订阅同一时刻只渲染一组：
 *  - 无订阅且没有弹窗 → onboarding 内
 *  - 添加弹窗处于输入步骤 → 弹窗内
 * 这样 `suggestion-item` 不会在 DOM 中重复，便于测试稳定定位。
 */
function syncSuggestions() {
  const onboardingActive = state.ready && state.feeds.length === 0 && !activeModal;
  fillSuggestionGrid(els.onboardingSuggestions, onboardingActive, (suggestion, btn) => {
    openAddModal({ url: suggestion.url, autoProbe: true, trigger: btn });
  });

  const addActive = activeModal === 'add-feed' && addState.step === 'input' && !addState.loading && !addState.adding;
  fillSuggestionGrid(els.addSuggestions, addActive, (suggestion) => {
    if (addState.loading || addState.adding) return;
    els.feedUrlInput.value = suggestion.url;
    addState.url = suggestion.url;
    probeAddFeed(suggestion.url);
  });
}

/* ========================================================================== */
/* 行内操作菜单                                                                */
/* ========================================================================== */

let rowMenuContext = null;

function closeRowMenu() {
  if (!els.rowMenu || els.rowMenu.hidden) return;
  els.rowMenu.hidden = true;
  els.rowMenu.innerHTML = '';
  document.querySelectorAll('.row-menu-btn.is-open').forEach((btn) => btn.classList.remove('is-open'));
  rowMenuContext = null;
}

function openRowMenu(button) {
  if (!button || !els.rowMenu) return;
  if (!els.rowMenu.hidden && rowMenuContext?.button === button) {
    closeRowMenu();
    return;
  }
  const kind = button.dataset.rowMenu;
  const menu = els.rowMenu;
  menu.innerHTML = '';
  menu.hidden = true;

  let items = [];
  if (kind === 'feed') {
    const feed = getFeedById(button.dataset.feedId);
    if (!feed) return;
    rowMenuContext = { kind, button, feedId: feed.id };
    items = [
      {
        testid: 'feed-menu-edit',
        label: '编辑订阅',
        icon: 'pencil',
        onClick: () => openEditFeed(feed.id, button, { fromManage: false }),
      },
      {
        testid: 'feed-menu-refresh',
        label: '立即刷新',
        icon: 'refresh',
        onClick: () => {
          refreshFeed(feed.id);
        },
      },
      { sep: true },
      {
        testid: 'feed-menu-delete',
        label: '删除订阅',
        icon: 'trash',
        danger: true,
        onClick: () => openDeleteFeedConfirm(feed.id, { fromManage: false, trigger: button }),
      },
    ];
  } else if (kind === 'folder') {
    const folder = getFolderById(button.dataset.folderId);
    if (!folder) return;
    rowMenuContext = { kind, button, folderId: folder.id };
    items = [
      {
        testid: 'folder-menu-rename',
        label: '重命名分组',
        icon: 'pencil',
        onClick: () => openAddFolder({ mode: 'rename', folderId: folder.id, trigger: button }),
      },
      { sep: true },
      {
        testid: 'folder-menu-delete',
        label: '删除分组',
        icon: 'trash',
        danger: true,
        onClick: () => openDeleteFolderConfirm(folder.id, { trigger: button }),
      },
    ];
  } else {
    return;
  }

  for (const item of items) {
    if (item.sep) {
      menu.appendChild(h('div', { class: 'row-menu-sep', role: 'separator' }));
      continue;
    }
    const btn = h('button', {
      type: 'button',
      class: `row-menu-item${item.danger ? ' is-danger' : ''}`,
      'data-testid': item.testid,
      role: 'menuitem',
    });
    btn.appendChild(iconSpan(item.icon, 15));
    btn.appendChild(h('span', { text: item.label }));
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      closeRowMenu();
      Promise.resolve()
        .then(() => item.onClick())
        .catch((error) => toast(error?.message || '操作失败，请稍后重试', 'error'));
    });
    menu.appendChild(btn);
  }

  menu.hidden = false;
  const rect = button.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = rect.right - menuRect.width + 4;
  left = clamp(left, 8, Math.max(8, window.innerWidth - menuRect.width - 8));
  let top = rect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - menuRect.height - 6);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  document.querySelectorAll('.row-menu-btn.is-open').forEach((el) => el.classList.remove('is-open'));
  button.classList.add('is-open');
}

/* ========================================================================== */
/* 弹窗通用管理                                                                */
/* ========================================================================== */

let activeModal = null;
let modalTrigger = null;
let modalReturnTo = null;

function getFocusable(layer) {
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(layer.querySelectorAll(selector)).filter((el) => !el.hidden && el.offsetParent !== null);
}

function trapFocus(event) {
  const layer = modalEls[activeModal];
  if (!layer) return;
  const focusables = getFocusable(layer);
  if (!focusables.length) {
    event.preventDefault();
    const dialog = layer.querySelector('.modal');
    if (dialog instanceof HTMLElement) dialog.focus({ preventScroll: true });
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !layer.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || !layer.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

function focusModal(name) {
  const layer = modalEls[name];
  if (!layer) return;
  let target = null;
  if (name === 'add-feed') {
    target = addState.step === 'input' ? els.feedUrlInput : els.confirmAddBtn.disabled ? els.feedUrlInput : els.confirmAddBtn;
  } else if (name === 'edit-feed') {
    target = els.editFeedTitle;
  } else if (name === 'add-folder') {
    target = els.addFolderName;
  } else if (name === 'confirm') {
    target = els.confirmCancel;
  } else {
    target = layer.querySelector('.modal');
  }
  if (target instanceof HTMLElement && !target.disabled && target.offsetParent !== null) {
    try {
      target.focus({ preventScroll: true });
      if ((name === 'edit-feed' || name === 'add-folder') && target instanceof HTMLInputElement) target.select();
    } catch {
      // 忽略聚焦失败
    }
  }
}

function renderModal(name) {
  if (name === 'add-feed') renderAddModal();
  else if (name === 'manage-feeds') renderManageModal();
  else if (name === 'edit-feed') renderEditFeedModal();
  else if (name === 'confirm') renderConfirmModal();
  else if (name === 'settings') {
    applySettingsToUi();
    renderSettingsShortcuts();
  } else if (name === 'shortcuts') renderShortcuts();
  else if (name === 'add-folder') renderAddFolderModal();
}

function openModal(name, { trigger = null, returnTo = null, keepTrigger = false } = {}) {
  if (!modalEls[name]) return;
  if (!activeModal && !keepTrigger) {
    modalTrigger = trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  closeRowMenu();
  for (const [key, layer] of Object.entries(modalEls)) layer.hidden = key !== name;
  activeModal = name;
  modalReturnTo = returnTo || null;
  document.body.classList.add('modal-open');
  renderModal(name);
  syncSuggestions();
  requestAnimationFrame(() => focusModal(name));
}

function closeModal({ returnTo = true, restoreFocus = true } = {}) {
  const current = activeModal;
  if (!current) return;
  const layer = modalEls[current];
  if (layer) layer.hidden = true;
  activeModal = null;
  const back = returnTo ? modalReturnTo : null;
  modalReturnTo = null;
  if (back && modalEls[back]) {
    openModal(back, { keepTrigger: true });
    return;
  }
  document.body.classList.remove('modal-open');
  syncSuggestions();
  if (
    restoreFocus &&
    modalTrigger &&
    document.contains(modalTrigger) &&
    !modalTrigger.disabled &&
    modalTrigger.offsetParent !== null
  ) {
    try {
      modalTrigger.focus({ preventScroll: true });
    } catch {
      // 忽略聚焦失败
    }
  }
  modalTrigger = null;
}

/* ========================================================================== */
/* 添加订阅弹窗                                                                */
/* ========================================================================== */

const addState = {
  step: 'input', // input | candidates | preview
  url: '',
  loading: false,
  error: '',
  candidates: [],
  preview: null,
  folderId: null,
  adding: false,
  probeSeq: 0,
  inlineFolder: false,
  newFolderName: '',
  newFolderError: '',
  creatingFolder: false,
  folderOptionsKey: '',
};

function resolveAddFolderId(folderId) {
  return folderId && getFolderById(folderId) ? folderId : null;
}

function openAddModal({ url = '', autoProbe = false, trigger = null } = {}) {
  addState.step = 'input';
  addState.url = url || '';
  addState.loading = false;
  addState.error = '';
  addState.candidates = [];
  addState.preview = null;
  addState.adding = false;
  addState.probeSeq += 1;
  addState.inlineFolder = false;
  addState.newFolderName = '';
  addState.newFolderError = '';
  addState.creatingFolder = false;
  addState.folderOptionsKey = '';
  addState.folderId =
    state.folderId && state.folderId !== UNCATEGORIZED_ID && getFolderById(state.folderId) ? state.folderId : null;
  if (els.feedUrlInput) els.feedUrlInput.value = addState.url;
  openModal('add-feed', { trigger });
  renderAddState();
  if (autoProbe && addState.url) {
    probeAddFeed(addState.url);
  }
}

function renderAddFolderOptions() {
  const select = els.feedFolderSelect;
  if (!select) return;
  const key = state.folders.map((folder) => `${folder.id}:${folder.name}`).join('|');
  if (addState.folderOptionsKey !== key) {
    select.innerHTML = '';
    select.appendChild(h('option', { value: '', text: UNCATEGORIZED_LABEL }));
    for (const folder of state.folders) select.appendChild(h('option', { value: folder.id, text: folder.name }));
    addState.folderOptionsKey = key;
  }
  addState.folderId = resolveAddFolderId(addState.folderId);
  select.value = addState.folderId || '';
}

function renderCandidates() {
  const box = els.candidateList;
  if (!box) return;
  box.innerHTML = '';
  if (!addState.candidates.length) return;
  for (const candidate of addState.candidates) {
    const url = candidate.url;
    const title = normalizeWhitespace(candidate.title || '') || getHostname(url) || 'RSS 订阅';
    const type = String(candidate.type || 'rss').toLowerCase();
    const typeLabel = type.includes('atom')
      ? 'Atom'
      : type.includes('json')
        ? 'JSON'
        : type.includes('rdf')
          ? 'RDF'
          : 'RSS';
    const btn = h(
      'button',
      { type: 'button', class: 'candidate-item', 'data-testid': 'candidate-item', 'data-url': url, title: `选择 ${title}` },
      h('span', { class: 'candidate-ico', html: icon('rss', { size: 16 }) }),
      h(
        'span',
        { class: 'candidate-text' },
        h('span', { class: 'candidate-title', text: title }),
        h('span', { class: 'candidate-url', text: url }),
      ),
      h('span', { class: 'candidate-type', text: typeLabel }),
      h('span', { class: 'candidate-arrow', html: icon('chevron-right', { size: 15 }) }),
    );
    btn.addEventListener('click', () => {
      if (addState.loading || addState.adding) return;
      if (els.feedUrlInput) els.feedUrlInput.value = url;
      addState.url = url;
      probeAddFeed(url);
    });
    box.appendChild(btn);
  }
}

function renderPreview() {
  const preview = addState.preview;
  if (!preview) return;
  const color = colorForString(preview.title || preview.url || 'feed');
  if (els.previewAvatar) {
    els.previewAvatar.style.setProperty('--feed-color', color);
    els.previewAvatar.textContent = getInitial(preview.title);
  }
  if (els.previewTitle) els.previewTitle.textContent = preview.title || '未命名订阅';
  if (els.previewSite) {
    const host = getHostname(preview.siteUrl || preview.url);
    els.previewSite.textContent = preview.siteUrl ? `${host} · ${preview.siteUrl}` : preview.url;
  }
  if (els.previewCount) {
    els.previewCount.textContent = preview.itemCount ? `共 ${preview.itemCount} 篇文章` : '暂无文章';
  }
  if (els.previewDesc) els.previewDesc.textContent = preview.description || '';
  if (els.previewItems) {
    els.previewItems.innerHTML = '';
    const items = Array.isArray(preview.items) ? preview.items.slice(0, 3) : [];
    if (!items.length) {
      els.previewItems.appendChild(h('li', { class: 'preview-empty', text: '这个订阅源暂时没有文章标题可预览。' }));
    } else {
      for (const item of items) {
        els.previewItems.appendChild(
          h(
            'li',
            { class: 'preview-item' },
            h('span', { class: 'preview-item-title', text: normalizeWhitespace(item.title || '') || '无标题' }),
          ),
        );
      }
    }
  }
}

function renderAddState({ syncInput = false } = {}) {
  if (syncInput && els.feedUrlInput) els.feedUrlInput.value = addState.url;

  if (els.addFeedError) {
    els.addFeedError.hidden = !addState.error;
    els.addFeedError.textContent = addState.error || '';
  }

  if (els.probeBtn) els.probeBtn.disabled = addState.loading || addState.adding;
  if (els.probeLabel) els.probeLabel.textContent = addState.loading ? '检测中…' : '检测订阅源';
  if (els.probeIcon) {
    els.probeIcon.innerHTML = icon(addState.loading ? 'loader' : 'search', { size: 15 });
    els.probeIcon.classList.toggle('sg-spin', addState.loading);
  }
  if (els.feedUrlInput) els.feedUrlInput.disabled = addState.adding;

  const step = addState.step;
  const suggestionsVisible = step === 'input' && !addState.loading && !addState.adding;
  if (els.feedCandidates) els.feedCandidates.hidden = step !== 'candidates';
  if (els.feedPreview) els.feedPreview.hidden = step !== 'preview';
  if (els.addSuggestionsSection) els.addSuggestionsSection.hidden = !suggestionsVisible;
  if (els.addOptions) els.addOptions.hidden = step !== 'preview';
  if (els.addBackBtn) els.addBackBtn.disabled = addState.loading || addState.adding;
  if (els.addBackBtn2) els.addBackBtn2.disabled = addState.loading || addState.adding;

  renderCandidates();
  if (step === 'preview') renderPreview();
  renderAddFolderOptions();

  const canAdd = step === 'preview' && Boolean(addState.preview) && !addState.adding && !addState.loading;
  if (els.confirmAddBtn) els.confirmAddBtn.disabled = !canAdd;
  if (els.confirmAddLabel) els.confirmAddLabel.textContent = addState.adding ? '订阅中…' : '订阅';

  if (els.newFolderInlineRow) els.newFolderInlineRow.hidden = !addState.inlineFolder;
  if (els.newFolderInlineBtn) els.newFolderInlineBtn.disabled = addState.adding;
  if (els.newFolderError) {
    els.newFolderError.hidden = !addState.newFolderError;
    els.newFolderError.textContent = addState.newFolderError || '';
  }

  syncSuggestions();
}

async function probeAddFeed(rawUrl) {
  const target = normalizeInputUrl(rawUrl);
  if (!target) {
    addState.error = '请输入有效的网址，例如 https://example.com/feed 或 https://example.com';
    addState.loading = false;
    addState.step = 'input';
    addState.preview = null;
    addState.candidates = [];
    renderAddState();
    els.feedUrlInput?.focus();
    return;
  }

  const seq = ++addState.probeSeq;
  addState.url = String(rawUrl ?? '').trim();
  addState.loading = true;
  addState.error = '';
  addState.step = 'input';
  addState.candidates = [];
  addState.preview = null;
  addState.inlineFolder = false;
  addState.newFolderError = '';
  renderAddState();

  try {
    const data = await sendToBackground(MSG.PROBE_FEED, { url: target });
    if (seq !== addState.probeSeq) return;
    addState.loading = false;

    if (data?.kind === 'candidates') {
      const candidates = Array.isArray(data.candidates)
        ? data.candidates.filter((candidate) => candidate && isHttpUrl(candidate.url))
        : [];
      if (!candidates.length) {
        addState.error = '这个页面里没有找到可用的订阅源，请尝试直接粘贴 RSS / Atom 地址';
        addState.step = 'input';
      } else {
        addState.candidates = candidates;
        addState.step = 'candidates';
        addState.error = '';
      }
    } else if (data?.kind === 'feed' && data.feed) {
      addState.preview = {
        url: normalizeUrl(data.feed.url || target) || target,
        title: normalizeWhitespace(data.feed.title || '') || getHostname(target) || '未命名订阅',
        siteUrl: isHttpUrl(data.feed.siteUrl) ? data.feed.siteUrl : '',
        description: normalizeWhitespace(data.feed.description || ''),
        icon: isHttpUrl(data.feed.icon) ? data.feed.icon : '',
        items: Array.isArray(data.items) ? data.items : [],
        itemCount: Number(data.itemCount) || (Array.isArray(data.items) ? data.items.length : 0),
      };
      addState.step = 'preview';
      addState.error = '';
      addState.folderId = resolveAddFolderId(addState.folderId);
    } else {
      addState.error = '没有识别到可用的订阅源，请检查地址后重试';
      addState.step = 'input';
    }
    renderAddState();
  } catch (error) {
    if (seq !== addState.probeSeq) return;
    addState.loading = false;
    addState.step = 'input';
    addState.preview = null;
    addState.candidates = [];
    addState.error = error?.message || '检测订阅源失败，请检查地址或网络后重试';
    renderAddState();
  }
}

function backToAddInput() {
  if (addState.loading || addState.adding) return;
  addState.probeSeq += 1;
  addState.step = 'input';
  addState.loading = false;
  addState.error = '';
  addState.candidates = [];
  addState.preview = null;
  addState.inlineFolder = false;
  addState.newFolderError = '';
  renderAddState();
  els.feedUrlInput?.focus();
  els.feedUrlInput?.select?.();
}

async function createInlineFolder() {
  if (addState.creatingFolder || addState.adding) return;
  const name = normalizeWhitespace(els.newFolderName?.value || '');
  if (!name) {
    addState.newFolderError = '请输入分组名称';
    renderAddState();
    els.newFolderName?.focus();
    return;
  }
  if (name.length > 30) {
    addState.newFolderError = '分组名称不能超过 30 个字符';
    renderAddState();
    return;
  }
  if (state.folders.some((folder) => String(folder.name).toLowerCase() === name.toLowerCase())) {
    addState.newFolderError = '已存在同名分组';
    renderAddState();
    return;
  }
  addState.creatingFolder = true;
  try {
    const order = state.folders.reduce((max, folder) => Math.max(max, Number(folder.order) || 0), -1) + 1;
    const folder = { id: uid('folder'), name, order, createdAt: Date.now() };
    await saveFolder(folder);
    state.folders = await getFolders();
    addState.folderId = folder.id;
    addState.folderOptionsKey = '';
    addState.inlineFolder = false;
    addState.newFolderName = '';
    addState.newFolderError = '';
    if (els.newFolderName) els.newFolderName.value = '';
    renderSidebar();
    renderAddState();
    toast(`已创建分组「${name}」`, 'success');
  } catch (error) {
    addState.newFolderError = `创建分组失败：${error?.message || '请稍后重试'}`;
    renderAddState();
  } finally {
    addState.creatingFolder = false;
  }
}

async function confirmAddFeed() {
  if (addState.adding || addState.loading) return;
  if (addState.step !== 'preview' || !addState.preview) {
    if (addState.step === 'input') toast('请先点击「检测订阅源」', 'info');
    return;
  }
  const preview = addState.preview;
  const folderId = resolveAddFolderId(addState.folderId);
  addState.adding = true;
  addState.error = '';
  renderAddState();

  try {
    const data = await sendToBackground(MSG.ADD_FEED, {
      url: preview.url,
      folderId: folderId || null,
      title: preview.title || undefined,
    });
    addState.adding = false;

    if (data?.needsChoice) {
      const candidates = Array.isArray(data.candidates)
        ? data.candidates.filter((candidate) => candidate && isHttpUrl(candidate.url))
        : [];
      addState.preview = null;
      addState.candidates = candidates;
      addState.step = candidates.length ? 'candidates' : 'input';
      addState.error = candidates.length ? '' : '这个地址包含多个订阅源，请重新输入具体地址';
      renderAddState();
      return;
    }

    if (data?.alreadyExists && data.feed) {
      addState.error = '已经订阅过这个源';
      renderAddState();
      closeModal({ returnTo: false, restoreFocus: false });
      await reloadData().catch(() => {});
      state.view = 'all';
      state.folderId = null;
      state.feedId = data.feed.id;
      state.query = '';
      if (els.searchInput) els.searchInput.value = '';
      resetSelection();
      renderAll();
      if (els.listBody) els.listBody.scrollTop = 0;
      toast('已经订阅过这个源，已为你定位到该订阅', 'info');
      return;
    }

    const feed = data?.feed;
    if (!feed || !feed.id) throw new Error('订阅源保存失败，请稍后重试');
    const added = Number(data?.added) || 0;
    closeModal({ returnTo: false, restoreFocus: false });
    await reloadData().catch(() => {});
    state.view = 'all';
    state.folderId = null;
    state.feedId = feed.id;
    state.query = '';
    if (els.searchInput) els.searchInput.value = '';
    resetSelection();
    renderAll();
    if (els.listBody) els.listBody.scrollTop = 0;
    toast(`已订阅《${feed.title || preview.title}》，共 ${added} 篇文章`, 'success');
  } catch (error) {
    addState.adding = false;
    addState.error = error?.message || '添加订阅失败，请稍后重试';
    renderAddState();
  }
}

function renderAddModal() {
  if (els.feedUrlInput) els.feedUrlInput.value = addState.url;
  renderAddState();
}

/* ========================================================================== */
/* 管理订阅弹窗                                                                */
/* ========================================================================== */

function buildManageRow(feed, counts) {
  const title = feed.title || getHostname(feed.url) || '未命名订阅';
  const color = feed.color || colorForString(title || feed.id);
  const unread = counts.byFeed[feed.id]?.unread || 0;
  const refreshing = state.feedRefreshing.has(feed.id);

  const row = h('div', { class: 'manage-row', 'data-testid': 'manage-feed-row', 'data-feed-id': feed.id });
  row.appendChild(
    h('span', { class: 'feed-avatar manage-avatar', style: { '--feed-color': color }, text: getInitial(title) }),
  );

  const main = h('div', { class: 'manage-main' });
  const titleLine = h('div', { class: 'manage-title-line' });
  titleLine.appendChild(h('span', { class: 'manage-title', text: title, title }));
  if (unread > 0) titleLine.appendChild(h('span', { class: 'manage-unread', text: `${unread} 未读` }));
  main.appendChild(titleLine);

  const meta = h('div', { class: 'manage-meta' });
  meta.appendChild(h('span', { class: 'manage-host', text: getHostname(feed.url) || feed.url || '' }));
  meta.appendChild(
    h('span', {
      text: feed.lastFetchedAt ? `更新于 ${formatRelativeTime(feed.lastFetchedAt) || '刚刚'}` : '尚未刷新',
      title: feed.lastFetchedAt ? formatDateTime(feed.lastFetchedAt) : '',
    }),
  );
  main.appendChild(meta);

  if (feed.lastError) {
    main.appendChild(
      h(
        'div',
        { class: 'manage-error' },
        iconSpan('alert-circle', 12),
        h('span', { text: `上次刷新失败：${feed.lastError}` }),
      ),
    );
  }
  row.appendChild(main);

  const actions = h('div', { class: 'manage-actions' });

  const refreshBtn = h('button', {
    type: 'button',
    class: 'icon-btn',
    'data-testid': 'manage-feed-refresh',
    'aria-label': `刷新 ${title}`,
    title: refreshing ? '正在刷新…' : '立即刷新',
    disabled: refreshing ? true : null,
  });
  refreshBtn.appendChild(iconSpan(refreshing ? 'loader' : 'refresh', 16, 1.8, refreshing ? 'sg-spin' : ''));
  refreshBtn.addEventListener('click', () => refreshFeed(feed.id));
  actions.appendChild(refreshBtn);

  const editBtn = h('button', {
    type: 'button',
    class: 'icon-btn',
    'data-testid': 'manage-feed-edit',
    'aria-label': `编辑 ${title}`,
    title: '编辑订阅',
    html: icon('pencil', { size: 15 }),
  });
  editBtn.addEventListener('click', () => openEditFeed(feed.id, editBtn, { fromManage: true }));
  actions.appendChild(editBtn);

  const deleteBtn = h('button', {
    type: 'button',
    class: 'icon-btn is-danger',
    'data-testid': 'manage-feed-delete',
    'aria-label': `删除 ${title}`,
    title: '删除订阅',
    html: icon('trash', { size: 15 }),
  });
  deleteBtn.addEventListener('click', () => openDeleteFeedConfirm(feed.id, { fromManage: true, trigger: deleteBtn }));
  actions.appendChild(deleteBtn);

  row.appendChild(actions);
  return row;
}

function renderManageModal() {
  if (!els.manageFeedList) return;
  const counts = getCounts();
  const realFeeds = state.feeds.filter((feed) => !feed.builtin && feed.id !== READ_LATER_FEED_ID);
  const grouped = groupFeeds(realFeeds, state.folders);
  if (els.manageSubtitle) {
    els.manageSubtitle.textContent = realFeeds.length
      ? `共 ${realFeeds.length} 个订阅 · ${counts.unread} 篇未读`
      : '还没有订阅，从第一个开始吧。';
  }

  els.manageFeedList.innerHTML = '';
  const sections = [];
  for (const folder of grouped.folders) {
    if (folder.feeds.length) sections.push({ id: folder.id, name: folder.name, icon: 'folder', feeds: folder.feeds });
  }
  if (grouped.uncategorized.length) {
    sections.push({
      id: UNCATEGORIZED_ID,
      name: UNCATEGORIZED_LABEL,
      icon: 'inbox',
      feeds: grouped.uncategorized,
    });
  }

  for (const section of sections) {
    const group = h('section', { class: 'manage-group' });
    group.appendChild(
      h(
        'div',
        { class: 'manage-group-head' },
        iconSpan(section.icon, 13),
        h('span', { text: section.name }),
        h('span', { class: 'manage-group-count', text: `${section.feeds.length} 个订阅` }),
      ),
    );
    for (const feed of section.feeds) group.appendChild(buildManageRow(feed, counts));
    els.manageFeedList.appendChild(group);
  }

  const empty = realFeeds.length === 0;
  els.manageFeedList.hidden = empty;
  if (els.manageEmpty) els.manageEmpty.hidden = !empty;
}

function openManageModal({ trigger = null } = {}) {
  openModal('manage-feeds', { trigger });
}

/* ========================================================================== */
/* 编辑订阅弹窗                                                                */
/* ========================================================================== */

const editState = { feedId: null, title: '', folderId: null, error: '', saving: false };

function openEditFeed(feedId, trigger = null, { fromManage = false } = {}) {
  const feed = getFeedById(feedId);
  if (!feed) {
    toast('订阅不存在或已被删除', 'error');
    return;
  }
  editState.feedId = feedId;
  editState.title = feed.title || '';
  editState.folderId = feed.folderId && getFolderById(feed.folderId) ? feed.folderId : null;
  editState.error = '';
  editState.saving = false;
  openModal('edit-feed', { trigger, returnTo: fromManage ? 'manage-feeds' : null });
}

function renderEditFeedModal() {
  const feed = getFeedById(editState.feedId);
  if (!feed) {
    closeModal({ returnTo: false, restoreFocus: false });
    return;
  }
  if (els.editFeedTitle) els.editFeedTitle.value = editState.title;
  if (els.editFeedFolder) {
    const select = els.editFeedFolder;
    select.innerHTML = '';
    select.appendChild(h('option', { value: '', text: UNCATEGORIZED_LABEL }));
    for (const folder of state.folders) select.appendChild(h('option', { value: folder.id, text: folder.name }));
    select.appendChild(h('option', { value: '__new__', text: '＋ 新建分组…' }));
    select.value = editState.folderId && getFolderById(editState.folderId) ? editState.folderId : '';
  }
  if (els.editFeedUrl) els.editFeedUrl.textContent = feed.url || '';
  if (els.editFeedError) {
    els.editFeedError.hidden = !editState.error;
    els.editFeedError.textContent = editState.error || '';
  }
  if (els.editFeedSave) {
    els.editFeedSave.disabled = editState.saving;
    els.editFeedSave.textContent = editState.saving ? '保存中…' : '保存修改';
  }
}

async function saveEditFeed() {
  if (editState.saving) return;
  const title = normalizeWhitespace(editState.title || '');
  if (!title) {
    editState.error = '订阅标题不能为空';
    renderEditFeedModal();
    els.editFeedTitle?.focus();
    return;
  }
  if (title.length > 80) {
    editState.error = '订阅标题不能超过 80 个字符';
    renderEditFeedModal();
    els.editFeedTitle?.focus();
    return;
  }
  const feed = getFeedById(editState.feedId);
  if (!feed) {
    editState.error = '订阅不存在或已被删除';
    renderEditFeedModal();
    return;
  }
  const folderId = editState.folderId && getFolderById(editState.folderId) ? editState.folderId : null;
  editState.saving = true;
  editState.error = '';
  renderEditFeedModal();
  try {
    await updateFeed(editState.feedId, { title, folderId, updatedAt: Date.now() });
    await reloadData();
    editState.saving = false;
    closeModal();
    renderAll();
    toast('订阅已更新', 'success');
  } catch (error) {
    editState.saving = false;
    editState.error = error?.message || '保存失败，请稍后重试';
    renderEditFeedModal();
  }
}

/* ========================================================================== */
/* 确认弹窗                                                                    */
/* ========================================================================== */

const confirmState = {
  title: '确认操作',
  message: '',
  okLabel: '确认',
  danger: true,
  busy: false,
  onConfirm: null,
};

function openConfirm({ title, message, okLabel = '确认', danger = true, onConfirm, trigger = null, returnTo = null }) {
  confirmState.title = title || '确认操作';
  confirmState.message = message || '';
  confirmState.okLabel = okLabel || '确认';
  confirmState.danger = danger !== false;
  confirmState.busy = false;
  confirmState.onConfirm = typeof onConfirm === 'function' ? onConfirm : null;
  openModal('confirm', { trigger, returnTo });
}

function renderConfirmModal() {
  if (els.confirmTitle) els.confirmTitle.textContent = confirmState.title;
  if (els.confirmMessage) els.confirmMessage.textContent = confirmState.message;
  if (els.confirmOk) {
    els.confirmOk.textContent = confirmState.busy ? '处理中…' : confirmState.okLabel;
    els.confirmOk.disabled = confirmState.busy;
    els.confirmOk.className = `btn ${confirmState.danger ? 'btn-danger' : 'btn-primary'}`;
  }
  const dialog = modalEls.confirm?.querySelector('.modal-confirm');
  if (dialog) dialog.classList.toggle('is-info', !confirmState.danger);
  if (els.confirmIcon) {
    els.confirmIcon.innerHTML = icon(confirmState.danger ? 'alert-triangle' : 'alert-circle', { size: 22 });
  }
}

async function handleConfirmOk() {
  if (confirmState.busy || typeof confirmState.onConfirm !== 'function') return;
  confirmState.busy = true;
  renderConfirmModal();
  try {
    await confirmState.onConfirm();
    confirmState.busy = false;
    if (activeModal === 'confirm') closeModal();
  } catch (error) {
    confirmState.busy = false;
    renderConfirmModal();
    toast(`操作失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

function openDeleteFeedConfirm(feedId, { fromManage = false, trigger = null } = {}) {
  const feed = getFeedById(feedId);
  if (!feed) {
    toast('订阅不存在或已被删除', 'error');
    return;
  }
  const title = feed.title || '这个订阅';
  const count = state.articles.filter((article) => article.feedId === feedId).length;
  openConfirm({
    title: '删除订阅',
    message: `删除《${title}》后，该订阅下的 ${count} 篇文章也会被永久删除，此操作无法撤销。`,
    okLabel: '删除订阅',
    danger: true,
    trigger,
    returnTo: fromManage ? 'manage-feeds' : null,
    onConfirm: async () => {
      const result = await deleteFeed(feedId);
      if (state.feedId === feedId) state.feedId = null;
      if (state.selectedArticleId) {
        const selected = getArticleById(state.selectedArticleId);
        if (selected && selected.feedId === feedId) resetSelection();
      }
      await reloadData();
      syncBadge();
      renderAll();
      if (els.listBody) els.listBody.scrollTop = 0;
      const removed = Number(result?.deletedArticles) || count;
      toast(`已删除《${title}》${removed ? `及 ${removed} 篇文章` : ''}`, 'success');
    },
  });
}

function openDeleteFolderConfirm(folderId, { trigger = null } = {}) {
  const folder = getFolderById(folderId);
  if (!folder) {
    toast('分组不存在或已被删除', 'error');
    return;
  }
  const count = state.feeds.filter((feed) => !feed.builtin && feed.folderId === folderId).length;
  const laterCount = state.articles.filter(
    (article) => article.feedId === READ_LATER_FEED_ID && article.savedFolderId === folderId,
  ).length;
  const movedParts = [];
  if (count) movedParts.push(`${count} 个订阅`);
  if (laterCount) movedParts.push(`${laterCount} 篇稍后阅读`);
  openConfirm({
    title: '删除分组',
    message: movedParts.length
      ? `删除分组「${folder.name}」后，其中的 ${movedParts.join('、')}会移入「未分组」，文章不会被删除。`
      : `确定要删除空分组「${folder.name}」吗？`,
    okLabel: '删除分组',
    danger: true,
    trigger,
    returnTo: null,
    onConfirm: async () => {
      await deleteFolder(folderId);
      if (state.folderId === folderId) state.folderId = null;
      if (state.laterFolderId === folderId) state.laterFolderId = null;
      await reloadData();
      syncBadge();
      renderAll();
      if (els.listBody) els.listBody.scrollTop = 0;
      toast(`已删除分组「${folder.name}」`, 'success');
    },
  });
}

/* ========================================================================== */
/* 设置 / 快捷键弹窗                                                           */
/* ========================================================================== */

function openSettingsModal({ trigger = null } = {}) {
  openModal('settings', { trigger });
}

function openShortcutsModal({ trigger = null } = {}) {
  openModal('shortcuts', { trigger: trigger || document.activeElement });
}

function renderShortcuts() {
  const list = els.shortcutsList;
  if (!list) return;
  list.innerHTML = '';
  for (const item of KEYBOARD_SHORTCUTS) {
    const row = h('div', { class: 'shortcut-row' });
    row.appendChild(h('span', { class: 'shortcut-label', text: item.label }));
    const keys = h('span', { class: 'shortcut-keys' });
    for (const key of item.keys) keys.appendChild(h('kbd', { text: key }));
    row.appendChild(keys);
    list.appendChild(row);
  }
}

function renderSettingsShortcuts() {
  const box = els.settingsShortcuts;
  if (!box) return;
  box.innerHTML = '';
  for (const item of KEYBOARD_SHORTCUTS) {
    const row = h('div', { class: 'shortcut-mini-item' });
    row.appendChild(h('span', { text: item.label }));
    const keys = h('span', { class: 'shortcut-mini-keys' });
    for (const key of item.keys) keys.appendChild(h('kbd', { text: key }));
    row.appendChild(keys);
    box.appendChild(row);
  }
}

async function saveSettingPatch(patch) {
  state.settings = { ...state.settings, ...patch };
  try {
    await saveSettings(patch);
  } catch (error) {
    toast(`设置保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function handleSettingThemeChange() {
  if (!els.settingTheme) return;
  await setTheme(els.settingTheme.value);
}

async function handleSettingRefreshIntervalChange() {
  if (!els.settingRefreshInterval) return;
  const value = Number(els.settingRefreshInterval.value) || 0;
  state.settings.refreshInterval = value;
  try {
    await saveSettings({ refreshInterval: value });
    toast('自动刷新间隔已保存', 'success');
  } catch (error) {
    toast(`设置保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

async function handleSettingNotifyChange() {
  if (!els.settingNotify) return;
  await saveSettingPatch({ notifyNewArticles: Boolean(els.settingNotify.checked) });
}

async function handleSettingMarkReadChange() {
  if (!els.settingMarkRead) return;
  await saveSettingPatch({ markReadOnOpen: Boolean(els.settingMarkRead.checked) });
}

async function handleSettingAutoFulltextChange() {
  if (!els.settingAutoFulltext) return;
  const checked = Boolean(els.settingAutoFulltext.checked);
  await saveSettingPatch({ autoFetchFullText: checked });
  if (checked) {
    const article = getSelectedArticle();
    if (article) maybeAutoFullText(article);
  }
}

async function handleSettingShowImagesChange() {
  if (!els.settingShowImages) return;
  const checked = Boolean(els.settingShowImages.checked);
  state.settings.showImages = checked;
  applyShowImages();
  await saveSettingPatch({ showImages: checked });
}

async function handleSettingSortChange() {
  if (!els.settingSort) return;
  const value = els.settingSort.value === 'oldest' ? 'oldest' : 'newest';
  state.sort = value;
  state.settings.sortOrder = value;
  updateSortButton();
  renderList();
  if (els.listBody) els.listBody.scrollTop = 0;
  await saveSettingPatch({ sortOrder: value });
}

async function handleSettingFontSizeInput() {
  if (!els.settingFontSize) return;
  const value = clamp(Number(els.settingFontSize.value) || DEFAULT_SETTINGS.readerFontSize, READER_FONT_MIN, READER_FONT_MAX);
  state.settings.readerFontSize = value;
  applyFontSize();
  try {
    await saveSettings({ readerFontSize: value });
  } catch (error) {
    toast(`字号保存失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

function openClearDataConfirm() {
  openConfirm({
    title: '清空全部数据',
    message: '将删除全部订阅、文章与分组，阅读偏好设置会保留。此操作无法撤销。',
    okLabel: '清空数据',
    danger: true,
    trigger: els.settingsClearBtn,
    returnTo: 'settings',
    onConfirm: async () => {
      await clearAllData();
      state.feeds = [];
      state.folders = [];
      state.articles = [];
      state.lastRefreshAt = 0;
      state.view = 'all';
      state.feedId = null;
      state.folderId = null;
      state.query = '';
      state.sort = state.settings.sortOrder === 'oldest' ? 'oldest' : 'newest';
      state.collapsedFolders.clear();
      state.autoTried.clear();
      persistCollapsedFolders();
      resetSelection();
      if (els.searchInput) els.searchInput.value = '';
      syncBadge();
      closeModal({ returnTo: false, restoreFocus: false });
      renderAll();
      if (els.listBody) els.listBody.scrollTop = 0;
      toast('已清空全部数据，偏好设置已保留', 'success');
    },
  });
}

/* ========================================================================== */
/* 新建 / 重命名分组弹窗                                                       */
/* ========================================================================== */

const folderModalState = { mode: 'create', folderId: null, name: '', error: '', saving: false };

function openAddFolder({ mode = 'create', folderId = null, trigger = null, returnTo = null } = {}) {
  const folder = folderId ? getFolderById(folderId) : null;
  if (mode === 'rename' && !folder) {
    toast('分组不存在或已被删除', 'error');
    return;
  }
  folderModalState.mode = mode === 'rename' ? 'rename' : 'create';
  folderModalState.folderId = mode === 'rename' ? folderId : null;
  folderModalState.name = mode === 'rename' && folder ? folder.name : '';
  folderModalState.error = '';
  folderModalState.saving = false;
  openModal('add-folder', { trigger, returnTo });
  if (els.addFolderName) els.addFolderName.value = folderModalState.name;
}

function renderAddFolderModal() {
  const isRename = folderModalState.mode === 'rename';
  if (els.addFolderHeading) els.addFolderHeading.textContent = isRename ? '重命名分组' : '新建分组';
  if (els.addFolderName) {
    els.addFolderName.value = folderModalState.name;
    els.addFolderName.placeholder = isRename ? '输入新的分组名称' : '例如：科技、设计、稍后读';
  }
  if (els.addFolderSave) {
    els.addFolderSave.textContent = folderModalState.saving ? '保存中…' : isRename ? '保存名称' : '创建分组';
    els.addFolderSave.disabled = folderModalState.saving;
  }
  if (els.addFolderError) {
    els.addFolderError.hidden = !folderModalState.error;
    els.addFolderError.textContent = folderModalState.error || '';
  }
}

async function saveAddFolder() {
  if (folderModalState.saving) return;
  const isRename = folderModalState.mode === 'rename';
  const name = normalizeWhitespace(folderModalState.name || '');
  const fail = (message) => {
    folderModalState.error = message;
    renderAddFolderModal();
    els.addFolderName?.focus();
  };
  if (!name) {
    fail('请输入分组名称');
    return;
  }
  if (name.length > 30) {
    fail('分组名称不能超过 30 个字符');
    return;
  }
  const existing = isRename ? getFolderById(folderModalState.folderId) : null;
  if (isRename && !existing) {
    fail('分组不存在或已被删除');
    return;
  }
  const duplicate = state.folders.some(
    (folder) => folder.id !== (isRename ? folderModalState.folderId : null) && String(folder.name).toLowerCase() === name.toLowerCase(),
  );
  if (duplicate) {
    fail('已存在同名分组');
    return;
  }

  folderModalState.saving = true;
  folderModalState.error = '';
  renderAddFolderModal();
  const returnToEdit = modalReturnTo === 'edit-feed';

  try {
    let folder;
    if (isRename) {
      folder = await updateFolder(folderModalState.folderId, { name });
    } else {
      const order = state.folders.reduce((max, item) => Math.max(max, Number(item.order) || 0), -1) + 1;
      folder = { id: uid('folder'), name, order, createdAt: Date.now() };
      await saveFolder(folder);
    }
    state.folders = await getFolders();
    folderModalState.saving = false;

    if (!isRename && returnToEdit) {
      editState.folderId = folder.id;
    }
    renderSidebar();
    closeModal();
    renderAll();
    if (isRename) toast(`分组已重命名为「${name}」`, 'success');
    else toast(`已创建分组「${name}」`, 'success');
  } catch (error) {
    folderModalState.saving = false;
    folderModalState.error = error?.message || '保存分组失败，请稍后重试';
    renderAddFolderModal();
  }
}

/* ========================================================================== */
/* OPML 导入 / 导出                                                            */
/* ========================================================================== */

function triggerImport() {
  if (activeModal) closeModal({ returnTo: false, restoreFocus: false });
  closeRowMenu();
  try {
    if (els.opmlFileInput) {
      els.opmlFileInput.value = '';
      els.opmlFileInput.click();
    }
  } catch {
    toast('无法打开文件选择器，请重试', 'error');
  }
}

async function handleOpmlFile(file) {
  if (!file) return;
  if (activeModal) closeModal({ returnTo: false, restoreFocus: false });
  let xml = '';
  try {
    xml = await file.text();
  } catch {
    toast('读取文件失败，请重试', 'error');
    return;
  }
  if (!xml || !xml.trim()) {
    toast('文件内容为空，请选择有效的 OPML 文件', 'error');
    return;
  }

  const loading = toast('正在导入 OPML…', 'info', { duration: 30000 });
  try {
    const result = await sendToBackground(MSG.IMPORT_OPML, { xml });
    loading?.remove?.();
    await reloadData();
    renderAll();
    if (els.listBody) els.listBody.scrollTop = 0;

    const imported = Number(result?.imported) || 0;
    const skipped = Number(result?.skipped) || 0;
    const failed = Number(result?.failed) || 0;
    const foldersCreated = Number(result?.foldersCreated) || 0;

    let summary = `导入完成：导入 ${imported} 个订阅`;
    if (skipped > 0) summary += `，跳过重复 ${skipped} 个`;
    if (failed > 0) summary += `，失败 ${failed} 个`;
    if (foldersCreated > 0) summary += `，新建 ${foldersCreated} 个分组`;
    toast(summary, failed > 0 && imported === 0 ? 'error' : 'success');

    const errors = Array.isArray(result?.errors) ? result.errors : [];
    if (errors.length) {
      const lines = errors
        .slice(0, 2)
        .map((item) => `${item.title || getHostname(item.url) || item.url || '订阅'}：${item.error || '导入失败'}`);
      toast(
        `部分订阅导入失败：\n${lines.join('\n')}${errors.length > 2 ? `\n…另有 ${errors.length - 2} 个` : ''}`,
        'error',
      );
    }
  } catch (error) {
    loading?.remove?.();
    toast(`导入失败：${error?.message || '请检查 OPML 文件后重试'}`, 'error');
  }
}

async function exportOpml() {
  if (!state.feeds.some((feed) => !feed.builtin)) {
    toast('还没有可导出的订阅', 'info');
    return;
  }
  try {
    const data = await sendToBackground(MSG.EXPORT_OPML, {});
    const xml = typeof data?.xml === 'string' ? data.xml : '';
    if (!xml) throw new Error('导出内容为空');
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const filename = data?.filename || `shiguang-rss-${stamp}.opml`;
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(`已导出 OPML：${filename}`, 'success');
  } catch (error) {
    toast(`导出失败：${error?.message || '请稍后重试'}`, 'error');
  }
}

/* ========================================================================== */
/* 搜索                                                                        */
/* ========================================================================== */

const searchDebounced = debounce((value) => {
  state.query = String(value ?? '').trim();
  renderList();
  if (els.listBody) els.listBody.scrollTop = 0;
}, 180);

function clearSearch({ focus = false } = {}) {
  searchDebounced.cancel?.();
  if (els.searchInput) els.searchInput.value = '';
  state.query = '';
  if (els.searchClear) els.searchClear.hidden = true;
  renderList();
  if (els.listBody) els.listBody.scrollTop = 0;
  if (focus) els.searchInput?.focus();
}

function focusSearch() {
  if (!els.searchInput) return;
  els.searchInput.focus();
  els.searchInput.select?.();
}

/* ========================================================================== */
/* 键盘快捷键                                                                  */
/* ========================================================================== */

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

function navigateArticle(direction) {
  const list = getList();
  if (!list.length) {
    toast('当前列表没有文章', 'info');
    return;
  }
  let next = null;
  if (!state.selectedArticleId || !list.some((article) => article.id === state.selectedArticleId)) {
    next = direction > 0 ? list[0] : list[list.length - 1];
  } else {
    next = findNeighborArticle(list, state.selectedArticleId, direction);
    if (!next) {
      toast(direction > 0 ? '已经是最后一篇了' : '已经是第一篇了', 'info');
      return;
    }
  }
  selectArticle(next.id, { markRead: true, scroll: true, openReading: true });
}

function handleKeydown(event) {
  const target = event.target;

  // 弹窗打开时：Tab 焦点陷阱、Esc 关闭、其余快捷键不触发
  if (activeModal) {
    if (event.key === 'Tab') {
      trapFocus(event);
      return;
    }
    if (event.key === 'Escape') {
      if (event.isComposing) return;
      event.preventDefault();
      closeModal();
      return;
    }
    return;
  }

  if (event.key === 'Escape') {
    if (event.isComposing) return;
    if (els.rowMenu && !els.rowMenu.hidden) {
      event.preventDefault();
      closeRowMenu();
      return;
    }
    if (document.activeElement === els.searchInput || (els.searchInput && els.searchInput.value) || state.query) {
      event.preventDefault();
      clearSearch({ focus: false });
      els.searchInput?.blur();
      return;
    }
    if (els.app.classList.contains('sidebar-open')) {
      event.preventDefault();
      closeSidebarDrawer();
      els.sidebarToggle?.focus();
      return;
    }
    if (els.app.classList.contains('is-reading') && window.innerWidth <= 760) {
      event.preventDefault();
      exitReadingView();
      return;
    }
    return;
  }

  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (isEditableTarget(target)) return;

  const key = event.key;
  if (key === '?') {
    event.preventDefault();
    openShortcutsModal({ trigger: target instanceof HTMLElement ? target : null });
    return;
  }
  if (key === '/') {
    event.preventDefault();
    focusSearch();
    return;
  }
  const lower = key.length === 1 ? key.toLowerCase() : key;
  if (lower === 'j' || lower === 'k') {
    if (event.repeat) return;
    event.preventDefault();
    navigateArticle(lower === 'j' ? 1 : -1);
    return;
  }
  if (lower === 'm') {
    if (event.repeat) return;
    event.preventDefault();
    toggleRead();
    return;
  }
  if (lower === 's') {
    if (event.repeat) return;
    event.preventDefault();
    toggleStar();
    return;
  }
  if (lower === 'o') {
    if (event.repeat) return;
    event.preventDefault();
    openOriginal();
    return;
  }
  if (lower === 'r') {
    if (event.repeat) return;
    event.preventDefault();
    refreshAll();
    return;
  }
}

/* ========================================================================== */
/* 事件绑定                                                                    */
/* ========================================================================== */

function bindModalEvents() {
  for (const layer of Object.values(modalEls)) {
    layer.addEventListener('click', (event) => {
      if (event.target === layer) closeModal();
    });
  }

  // 通用关闭按钮（带 data-modal-close）
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-modal-close]') : null;
    if (target && activeModal) {
      event.preventDefault();
      closeModal();
    }
  });

  // 添加订阅
  els.addFeedForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (addState.loading || addState.adding) return;
    probeAddFeed(els.feedUrlInput?.value || '');
  });
  els.feedUrlInput?.addEventListener('input', () => {
    if (addState.adding) return;
    addState.url = els.feedUrlInput.value;
    addState.probeSeq += 1;
    addState.loading = false;
    if (addState.step !== 'input') {
      addState.step = 'input';
      addState.preview = null;
      addState.candidates = [];
    }
    if (addState.error) addState.error = '';
    addState.inlineFolder = false;
    addState.newFolderError = '';
    renderAddState();
  });
  els.feedUrlInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && addState.inlineFolder) {
      event.stopPropagation();
      addState.inlineFolder = false;
      addState.newFolderError = '';
      renderAddState();
    }
  });
  els.addBackBtn?.addEventListener('click', backToAddInput);
  els.addBackBtn2?.addEventListener('click', backToAddInput);
  els.newFolderInline?.addEventListener('click', () => {
    if (addState.adding) return;
    addState.inlineFolder = !addState.inlineFolder;
    addState.newFolderName = '';
    addState.newFolderError = '';
    if (els.newFolderName) els.newFolderName.value = '';
    renderAddState();
    if (addState.inlineFolder) els.newFolderName?.focus();
  });
  els.newFolderCreate?.addEventListener('click', () => {
    createInlineFolder();
  });
  els.newFolderCancel?.addEventListener('click', () => {
    addState.inlineFolder = false;
    addState.newFolderName = '';
    addState.newFolderError = '';
    renderAddState();
  });
  els.newFolderName?.addEventListener('input', () => {
    addState.newFolderName = els.newFolderName.value;
    if (addState.newFolderError) {
      addState.newFolderError = '';
      if (els.newFolderError) els.newFolderError.hidden = true;
    }
  });
  els.newFolderName?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createInlineFolder();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      addState.inlineFolder = false;
      addState.newFolderError = '';
      renderAddState();
      els.feedUrlInput?.focus();
    }
  });
  els.feedFolderSelect?.addEventListener('change', () => {
    addState.folderId = els.feedFolderSelect.value || null;
  });
  els.confirmAddBtn?.addEventListener('click', () => {
    confirmAddFeed();
  });
  els.addModalImportBtn?.addEventListener('click', () => triggerImport());

  // 管理订阅
  els.manageAddBtn?.addEventListener('click', () => openAddModal({ trigger: els.manageAddBtn }));
  els.manageEmptyAdd?.addEventListener('click', () => openAddModal({ trigger: els.manageEmptyAdd }));
  els.manageImportBtn?.addEventListener('click', () => triggerImport());
  els.manageExportBtn?.addEventListener('click', () => {
    exportOpml();
  });

  // 编辑订阅
  els.editFeedTitle?.addEventListener('input', () => {
    editState.title = els.editFeedTitle.value;
    if (editState.error) {
      editState.error = '';
      if (els.editFeedError) {
        els.editFeedError.hidden = true;
        els.editFeedError.textContent = '';
      }
    }
  });
  els.editFeedTitle?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveEditFeed();
    }
  });
  els.editFeedFolder?.addEventListener('change', () => {
    const value = els.editFeedFolder.value;
    if (value === '__new__') {
      openAddFolder({ mode: 'create', trigger: els.editFeedFolder, returnTo: 'edit-feed' });
      return;
    }
    editState.folderId = value || null;
  });
  els.editFeedSave?.addEventListener('click', () => {
    saveEditFeed();
  });

  // 确认弹窗
  els.confirmOk?.addEventListener('click', () => {
    handleConfirmOk();
  });

  // 设置
  els.settingTheme?.addEventListener('change', () => {
    handleSettingThemeChange();
  });
  els.settingRefreshInterval?.addEventListener('change', () => {
    handleSettingRefreshIntervalChange();
  });
  els.settingNotify?.addEventListener('change', () => {
    handleSettingNotifyChange();
  });
  els.settingMarkRead?.addEventListener('change', () => {
    handleSettingMarkReadChange();
  });
  els.settingAutoFulltext?.addEventListener('change', () => {
    handleSettingAutoFulltextChange();
  });
  els.settingShowImages?.addEventListener('change', () => {
    handleSettingShowImagesChange();
  });
  els.settingSort?.addEventListener('change', () => {
    handleSettingSortChange();
  });
  els.settingFontSize?.addEventListener('input', () => {
    handleSettingFontSizeInput();
  });
  els.settingsImportBtn?.addEventListener('click', () => triggerImport());
  els.settingsExportBtn?.addEventListener('click', () => {
    exportOpml();
  });
  els.settingsClearBtn?.addEventListener('click', () => openClearDataConfirm());

  // 分组弹窗
  els.addFolderName?.addEventListener('input', () => {
    folderModalState.name = els.addFolderName.value;
    if (folderModalState.error) {
      folderModalState.error = '';
      if (els.addFolderError) {
        els.addFolderError.hidden = true;
        els.addFolderError.textContent = '';
      }
    }
  });
  els.addFolderName?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveAddFolder();
    }
  });
  els.addFolderSave?.addEventListener('click', () => {
    saveAddFolder();
  });

  // 错误重试
  els.appErrorRetry?.addEventListener('click', () => location.reload());
}

function bindStaticEvents() {
  // 侧栏导航
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => selectView(btn.dataset.view));
  });
  els.addFeedBtn?.addEventListener('click', () => openAddModal({ trigger: els.addFeedBtn }));
  els.manageFeedsBtn?.addEventListener('click', () => openManageModal({ trigger: els.manageFeedsBtn }));
  els.settingsBtn?.addEventListener('click', () => openSettingsModal({ trigger: els.settingsBtn }));
  els.newFolderBtn?.addEventListener('click', () => openAddFolder({ mode: 'create', trigger: els.newFolderBtn }));
  els.onboardingAddBtn?.addEventListener('click', () => openAddModal({ trigger: els.onboardingAddBtn }));
  els.onboardingImportBtn?.addEventListener('click', () => triggerImport());

  // 抽屉
  els.sidebarToggle?.addEventListener('click', () => {
    if (els.app.classList.contains('sidebar-open')) {
      closeSidebarDrawer();
      els.sidebarToggle.focus();
    } else {
      openSidebarDrawer();
      els.sidebarClose?.focus();
    }
  });
  els.sidebarClose?.addEventListener('click', () => {
    closeSidebarDrawer();
    els.sidebarToggle?.focus();
  });
  els.sidebarScrim?.addEventListener('click', () => {
    closeSidebarDrawer();
  });

  // 侧栏树（委托）
  els.feedTree?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const menuBtn = target.closest('[data-row-menu]');
    if (menuBtn instanceof HTMLElement) {
      event.stopPropagation();
      openRowMenu(menuBtn);
      return;
    }
    const caret = target.closest('[data-folder-toggle]');
    if (caret instanceof HTMLElement) {
      event.stopPropagation();
      toggleFolderCollapse(caret.dataset.folderToggle);
      return;
    }
    const laterRow = target.closest('[data-testid="later-group-item"]');
    if (laterRow instanceof HTMLElement) {
      selectLater(laterRow.dataset.folderId || null);
      return;
    }
    const folderRow = target.closest('[data-testid="folder-item"], [data-testid="uncategorized-item"]');
    if (folderRow instanceof HTMLElement) {
      selectFolder(folderRow.dataset.folderId);
      return;
    }
    const feedRow = target.closest('[data-testid="feed-item"]');
    if (feedRow instanceof HTMLElement) {
      selectFeed(feedRow.dataset.feedId);
    }
  });
  els.feedTree?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches('.folder-row, .feed-row')) return;
    event.preventDefault();
    if (target.dataset.testid === 'later-group-item') {
      selectLater(target.dataset.folderId || null);
    } else if (target.dataset.testid === 'folder-item' || target.dataset.testid === 'uncategorized-item') {
      selectFolder(target.dataset.folderId);
    } else if (target.dataset.testid === 'feed-item') {
      selectFeed(target.dataset.feedId);
    }
  });

  // 列表
  els.articleList?.addEventListener('click', (event) => {
    const item = event.target instanceof Element ? event.target.closest('[data-testid="article-item"]') : null;
    if (!(item instanceof HTMLElement)) return;
    selectArticle(item.dataset.articleId);
  });
  els.articleList?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches('[data-testid="article-item"]')) return;
    event.preventDefault();
    selectArticle(target.dataset.articleId);
  });

  // 列表工具
  els.markAllReadBtn?.addEventListener('click', () => markAllRead());
  els.sortBtn?.addEventListener('click', () => toggleSort());
  els.refreshBtn?.addEventListener('click', () => refreshAll());

  // 搜索
  els.searchForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    searchDebounced.cancel?.();
    state.query = String(els.searchInput?.value || '').trim();
    if (els.searchClear) els.searchClear.hidden = !els.searchInput?.value;
    renderList();
    if (els.listBody) els.listBody.scrollTop = 0;
    els.searchInput?.blur();
  });
  els.searchInput?.addEventListener('input', () => {
    if (els.searchClear) els.searchClear.hidden = !els.searchInput.value;
    searchDebounced(els.searchInput.value);
  });
  els.searchClear?.addEventListener('click', () => clearSearch({ focus: true }));

  // 阅读工具栏
  els.backToList?.addEventListener('click', () => exitReadingView());
  els.starBtn?.addEventListener('click', () => toggleStar());
  els.readToggleBtn?.addEventListener('click', () => toggleRead());
  els.fulltextBtn?.addEventListener('click', () => handleFulltextClick());
  els.removeLaterBtn?.addEventListener('click', () => openRemoveLaterConfirm());
  els.openOriginal?.addEventListener('click', () => openOriginal());
  els.fontDecrease?.addEventListener('click', () => changeFontSize(-1));
  els.fontIncrease?.addEventListener('click', () => changeFontSize(1));
  els.themeToggle?.addEventListener('click', () => cycleTheme());

  // 文件导入
  els.opmlFileInput?.addEventListener('change', () => {
    const file = els.opmlFileInput.files && els.opmlFileInput.files[0];
    els.opmlFileInput.value = '';
    if (file) handleOpmlFile(file);
  });

  // 行内菜单外部点击 / 滚动 / 窗口变化
  document.addEventListener('click', (event) => {
    if (!els.rowMenu || els.rowMenu.hidden) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('#row-menu') || target.closest('[data-row-menu]')) return;
    closeRowMenu();
  });
  els.feedTree?.addEventListener('scroll', () => closeRowMenu(), { passive: true });
  els.listBody?.addEventListener('scroll', () => closeRowMenu(), { passive: true });
  window.addEventListener('resize', () => closeRowMenu());
  window.addEventListener('blur', () => closeRowMenu());

  // 键盘
  document.addEventListener('keydown', handleKeydown);

  // 定期刷新相对时间
  window.setInterval(() => {
    if (state.ready) updateRefreshUi();
  }, 60000);
}

/* ========================================================================== */
/* URL 参数与初始化                                                            */
/* ========================================================================== */

async function applyUrlParams() {
  let params;
  try {
    params = new URLSearchParams(location.search);
  } catch {
    return;
  }

  const view = params.get('view');
  if (view && VIEW_META[view]) state.view = view;

  const feedParam = params.get('feed');
  if (feedParam && getFeedById(feedParam)) {
    state.feedId = feedParam;
    state.folderId = null;
    if (!view) state.view = 'all';
  }
  const folderParam = params.get('folder');
  if (!state.feedId && folderParam && (folderParam === UNCATEGORIZED_ID || getFolderById(folderParam))) {
    if (state.view === 'read_later') {
      state.laterFolderId = folderParam;
    } else {
      state.folderId = folderParam;
      state.feedId = null;
      if (!view) state.view = 'all';
    }
  }

  const articleParam = params.get('article');
  if (articleParam && getArticleById(articleParam)) {
    await selectArticle(articleParam, { markRead: state.settings.markReadOnOpen, scroll: false, openReading: true });
  }

  const addParam = params.get('add');
  if (addParam !== null) {
    if (addParam === '1' || addParam === '') openAddModal({ trigger: null });
    else openAddModal({ url: addParam, autoProbe: true, trigger: null });
  } else if (params.get('manage') === '1') {
    openManageModal({ trigger: null });
  } else if (params.get('settings') === '1') {
    openSettingsModal({ trigger: null });
  }
}

let unsubscribeSettings = null;
let unsubscribeBackground = null;
let unsubscribeSystemTheme = null;

async function init() {
  hydrateStaticIcons();
  loadCollapsedFolders();
  bindStaticEvents();
  bindModalEvents();
  renderShortcuts();
  renderSettingsShortcuts();

  try {
    unsubscribeSettings = onSettingsChanged(handleSettingsChanged);
    unsubscribeBackground = onBackgroundEvent(handleBackgroundEvent);
    unsubscribeSystemTheme = watchSystemTheme(
      () => state.settings.theme,
      () => {
        applyTheme('system');
        updateThemeToggle();
      },
    );
  } catch {
    // 非扩展环境或监听失败时忽略
  }

  try {
    await loadInitialData();
    state.ready = true;
    hideSkeleton();
    applySettingsToUi();
    await applyUrlParams();
    renderAll();
    updateRefreshUi();
  } catch (error) {
    showFatalError(error);
  }
}

// 页面卸载时释放监听
window.addEventListener('beforeunload', () => {
  try {
    unsubscribeSettings?.();
    unsubscribeBackground?.();
    unsubscribeSystemTheme?.();
  } catch {
    // 忽略
  }
});

// 启动
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    init();
  });
} else {
  init();
}

// 供调试 / 测试排查（不暴露到全局命名空间之外）
void APP_NAME;
void APP_VERSION;
