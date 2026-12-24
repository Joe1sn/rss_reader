/**
 * 拾光 RSS — 共享常量与默认配置
 * 所有扩展页面、后台 service worker 与测试共用。
 */

export const APP_NAME = '拾光 RSS';
export const APP_TAGLINE = '把世界，收进一个安静的角落';
export const APP_VERSION = '1.0.0';

export const DB_NAME = 'shiguang_rss';
export const DB_VERSION = 1;

export const STORE = Object.freeze({
  FEEDS: 'feeds',
  ARTICLES: 'articles',
  FOLDERS: 'folders',
  META: 'meta',
});

export const SETTINGS_KEY = 'settings';
export const ALARM_NAME = 'shiguang-refresh';
export const NOTIFICATION_ID = 'shiguang-new-articles';
export const CONTEXT_MENU_ID = 'shiguang-subscribe-page';

export const UNCATEGORIZED_ID = '__uncategorized__';
export const UNCATEGORIZED_LABEL = '未分组';

/** 稍后阅读内置订阅源 ID：只存在于页面内存，不写入 feeds 表，也不参与刷新 / OPML。 */
export const READ_LATER_FEED_ID = '__read_later__';
export const READ_LATER_TITLE = '稍后阅读';

/** 每次抓取最多处理的最新文章数，避免异常源一次写入上万条。 */
export const MAX_ITEMS_PER_FETCH = 100;
export const FETCH_TIMEOUT_MS = 20000;
export const FULLTEXT_TIMEOUT_MS = 20000;
/** 正文字数低于该值时，打开文章会尝试自动提取全文。 */
export const FULLTEXT_MIN_LENGTH = 420;
/** 读取全文后，最多保留的 HTML 字符数。 */
export const FULLTEXT_MAX_HTML = 240000;

export const READER_FONT_MIN = 15;
export const READER_FONT_MAX = 24;
export const READER_FONT_STEP = 1;

export const DEFAULT_SETTINGS = Object.freeze({
  /** system | light | dark */
  theme: 'system',
  /** 自动刷新间隔（分钟），0 表示仅手动刷新 */
  refreshInterval: 30,
  notifyNewArticles: true,
  markReadOnOpen: true,
  autoFetchFullText: true,
  showImages: true,
  /** 阅读区正文字号（px） */
  readerFontSize: 18,
  /** newest | oldest */
  sortOrder: 'newest',
});

export const REFRESH_INTERVAL_OPTIONS = Object.freeze([
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每小时' },
  { value: 180, label: '每 3 小时' },
  { value: 0, label: '仅手动刷新' },
]);

export const VIEWS = Object.freeze({
  ALL: 'all',
  UNREAD: 'unread',
  STARRED: 'starred',
  READ: 'read',
  READ_LATER: 'read_later',
});

export const VIEW_META = Object.freeze({
  all: { label: '全部文章', emptyTitle: '还没有文章', emptyHint: '添加一个 RSS 订阅，新的文章会出现在这里。' },
  unread: { label: '未读', emptyTitle: '全部读完了', emptyHint: '去添加一些新的订阅，或者到「全部文章」里重温旧文。' },
  starred: { label: '收藏', emptyTitle: '还没有收藏', emptyHint: '读到喜欢的文章时，点一下星标，它就会留在这里。' },
  read: { label: '已读', emptyTitle: '还没有已读文章', emptyHint: '读完的文章会归档在这里。' },
  read_later: {
    label: '稍后阅读',
    emptyTitle: '还没有稍后阅读的文章',
    emptyHint: '在文章网页点击浏览器工具栏的拾光 RSS 图标，选择分组后「加入稍后阅读」，文章就会出现在这里。',
  },
});

/** 后台与页面之间的消息类型。 */
export const MSG = Object.freeze({
  REFRESH_ALL: 'refreshAll',
  REFRESH_FEED: 'refreshFeed',
  PROBE_FEED: 'probeFeed',
  ADD_FEED: 'addFeed',
  IMPORT_OPML: 'importOpml',
  EXPORT_OPML: 'exportOpml',
  SYNC_BADGE: 'syncBadge',
  GET_REFRESH_STATE: 'getRefreshState',
  OPEN_READER: 'openReader',
  ADD_READ_LATER: 'addReadLater',
  ENRICH_READ_LATER: 'enrichReadLater',
  REMOVE_READ_LATER: 'removeReadLater',
});

/** 后台广播给所有扩展页面的事件。 */
export const EVENT = Object.freeze({
  DATA_CHANGED: 'dataChanged',
  REFRESH_STATE: 'refreshState',
});

export const FEED_COLORS = Object.freeze([
  '#2f7a5f',
  '#c96f43',
  '#b8863b',
  '#5d7aa6',
  '#8a6aa8',
  '#3f8c8c',
  '#a85c6b',
  '#6b7f3f',
]);

export const SUGGESTED_FEEDS = Object.freeze([
  {
    id: 'ruanyifeng',
    title: '阮一峰的网络日志',
    url: 'https://www.ruanyifeng.com/blog/atom.xml',
    siteUrl: 'https://www.ruanyifeng.com/blog/',
    description: '科技与人文的每周思考',
    tag: '科技',
  },
  {
    id: 'sspai',
    title: '少数派',
    url: 'https://sspai.com/feed',
    siteUrl: 'https://sspai.com/',
    description: '高效工作，品质生活',
    tag: '数字生活',
  },
  {
    id: '36kr',
    title: '36氪',
    url: 'https://36kr.com/feed',
    siteUrl: 'https://36kr.com/',
    description: '让一部分人先看到未来',
    tag: '商业',
  },
  {
    id: 'ifanr',
    title: '爱范儿',
    url: 'https://www.ifanr.com/feed',
    siteUrl: 'https://www.ifanr.com/',
    description: '关注明日产品的数字生活媒体',
    tag: '科技',
  },
  {
    id: 'appinn',
    title: '小众软件',
    url: 'https://www.appinn.com/feed/',
    siteUrl: 'https://www.appinn.com/',
    description: '分享免费、小巧、有趣、实用的软件',
    tag: '效率',
  },
  {
    id: 'hn',
    title: 'Hacker News',
    url: 'https://hnrss.org/frontpage',
    siteUrl: 'https://news.ycombinator.com/',
    description: 'Hacker News 每日热门讨论',
    tag: '技术',
  },
  {
    id: 'verge',
    title: 'The Verge',
    url: 'https://www.theverge.com/rss/index.xml',
    siteUrl: 'https://www.theverge.com/',
    description: 'Technology, science, art, and culture',
    tag: '科技',
  },
  {
    id: 'smashing',
    title: 'Smashing Magazine',
    url: 'https://www.smashingmagazine.com/feed/',
    siteUrl: 'https://www.smashingmagazine.com/',
    description: 'Web design and development articles',
    tag: '设计',
  },
]);

/** 快捷键说明，供快捷键弹窗与 README 共用。 */
export const KEYBOARD_SHORTCUTS = Object.freeze([
  { keys: ['J'], label: '下一篇' },
  { keys: ['K'], label: '上一篇' },
  { keys: ['M'], label: '标记已读 / 未读' },
  { keys: ['S'], label: '收藏 / 取消收藏' },
  { keys: ['O'], label: '打开原文' },
  { keys: ['R'], label: '刷新全部订阅' },
  { keys: ['/'], label: '聚焦搜索框' },
  { keys: ['?'], label: '打开快捷键帮助' },
  { keys: ['Esc'], label: '关闭弹窗 / 退出搜索' },
]);

export const FILTER_LABELS = Object.freeze({
  all: '全部',
  unread: '未读',
  starred: '收藏',
  read: '已读',
});
