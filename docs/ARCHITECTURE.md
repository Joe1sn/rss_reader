# 拾光 RSS — 架构与协作契约

> 这是团队协作的唯一契约。实现前先通读本文件；如发现契约需要调整，先告知 lead，不要单方面改名或改数据结构。

## 1. 产品目标

一个可直接在 Chrome 中加载的 Manifest V3 扩展，用于**管理 RSS 订阅、自动/手动更新文章、在沉浸式阅读界面中阅读文章**。

核心用户流程：

1. 首次打开：看到欢迎页 / 空状态，点击「添加订阅」，输入 RSS 地址或网站地址，自动发现订阅源并预览，选择分组后订阅。
2. 阅读：在阅读器（三栏：订阅侧栏在左 / 阅读区居中 / 文章列表在右）中浏览、搜索、筛选未读/收藏/已读/稍后阅读，点击文章阅读；支持提取全文、调整字号、切换主题、收藏、标记已读/未读、打开原文。
3. 更新：后台按设定间隔自动刷新全部订阅（`chrome.alarms`），也可手动刷新；新文章写入 IndexedDB，角标显示未读数，可选系统通知；页面实时刷新。
4. 管理：编辑订阅标题与分组、删除订阅、刷新单个订阅、创建/重命名/删除分组、OPML 导入导出、设置（刷新间隔、通知、阅读偏好、主题）、清理数据。
5. 稍后阅读：停留在文章网页时点击工具栏图标，在 popup 选择分组（默认未分组）保存当前页面；扩展保存链接并缓存正文快照，阅读器可按「稍后阅读」总览、按保存分组或普通分组查看，并可移除。
6. 弹窗：点击工具栏图标查看未读数与最近未读文章，快速刷新、打开阅读器、添加订阅、订阅当前页面，以及稍后阅读当前页面。

视觉方向：**纸感暖白 × 森林绿 × 陶土橙**。侧栏深森林绿，阅读区米白纸张质感，文章列表暖白置于阅读区右侧以让文章栏居中（详见第 5 节）；阅读区排版参考 Typora 的 Pixyll 主题（Merriweather 正文 / Lato 标题），界面使用无衬线字体；克制、安静、有编辑感，避免“后台管理系统”风格。

## 2. 目录结构与文件归属

```
manifest.json                     # lead
reader.html                       # reader-ui
popup.html                        # popup-ui
src/background.js                 # lead
src/core/constants.js             # lead
src/core/utils.js                 # lead
src/core/db.js                    # lead
src/core/selectors.js             # lead
src/core/settings.js              # lead
src/core/messaging.js             # lead
src/core/feed-parser.js           # feed-engine
src/core/opml.js                  # feed-engine
src/core/sanitize.js              # feed-engine
src/core/extract.js               # feed-engine
src/core/fulltext.js              # feed-engine
src/ui/tokens.css                 # lead
src/ui/theme-init.js              # lead
src/ui/theme.js                   # lead
src/ui/icons.js                   # lead
src/ui/reader.js / reader.css     # reader-ui（可拆分子模块）
src/ui/popup.js / popup.css       # popup-ui
vendor/*.js                       # lead（已生成，勿手改）
assets/icons/*.png                # lead（已生成）
assets/logo-mark.svg              # lead
scripts/build-vendor.mjs          # lead
scripts/make-icons.py             # lead
tests/unit/*.test.js              # 各模块负责人
tests/e2e/**                      # qa
docs/**                           # lead / qa 截图
README.md                         # lead
```

**不要修改别人拥有的文件。** 需要对方改动时发消息给 lead 或直接告知对应负责人。QA 只写 `tests/e2e/**` 和 `docs/screenshots/**`；发现应用缺陷报告给 lead，不直接改应用代码。

## 3. 数据模型

### 3.1 Feed（`feeds` store，keyPath `id`）

```js
{
  id: 'f_xxx',                 // uid('f')
  url: 'https://example.com/feed',   // 规范化后的订阅源 URL
  title: '少数派',
  siteUrl: 'https://sspai.com',
  description: '...',
  icon: '',                    // 可选，订阅源图标 URL
  folderId: 'folder_x' | null, // null = 未分组
  createdAt: 1760000000000,
  updatedAt: 1760000000000,
  lastFetchedAt: 0,
  lastError: '',               // 最近一次刷新错误；成功后清空
  etag: '',                    // 条件请求
  lastModified: '',
  itemCount: 0,
  color: '#2f7a5f',            // 可选，UI 可自行按 id/title 计算
}
```

### 3.2 Article（`articles` store，keyPath `id`）

```js
{
  id: 'a_xxx',                 // makeArticleId(feedId, item)
  feedId: 'f_xxx',
  guid: '...',
  title: '文章标题',
  link: 'https://example.com/post',
  author: '',
  summary: '纯文本摘要（<= 300 字）',
  contentHtml: '<p>订阅源提供的正文/摘要 HTML（原始，渲染前必须净化）</p>',
  contentText: '纯文本正文（用于搜索与阅读时长）',
  publishedAt: 1760000000000, // 毫秒；缺失时由后台用抓取时间
  fetchedAt: 1760000000000,
  image: 'https://...',        // 封面图，可空
  categories: ['科技'],
  readingTime: 3,              // 分钟
  read: 0,                     // 0/1（数字，IndexedDB 索引）
  starred: 0,                  // 0/1
  readAt: 0,
  // 全文提取缓存（可选字段，缺省视为无）
  fullContentHtml: '',
  fullContentText: '',
  fullContentTitle: '',
  fullContentByline: '',
  fullContentFetchedAt: 0,
  fullContentError: '',
  // 稍后阅读专用字段（仅 feedId === '__read_later__' 的文章使用）
  savedAt: 1760000000000,      // 保存时间
  savedFolderId: 'folder_x' | null, // 保存时选择的分组；null = 未分组
}
```

**去重规则**：文章 ID 由 `makeArticleId(feedId, {guid, link, title, publishedAt})` 生成。刷新时已存在的文章必须保留 `read` / `starred` / `readAt` 以及已缓存的全文内容；只更新标题、摘要、正文、发布时间等订阅源字段。新文章 `read=0, starred=0`。

**稍后阅读（read later）**：
- 使用保留 feedId `READ_LATER_FEED_ID = '__read_later__'`、标题 `READ_LATER_TITLE = '稍后阅读'`；文章 ID 由 `makeArticleId(READ_LATER_FEED_ID, {guid: normalizedUrl, link: normalizedUrl, ...})` 生成，同一 URL 重复保存只更新 `savedFolderId` / 标题，不新增文章。
- 只写入 `articles` 表，**不创建 Feed 记录**，因此刷新、管理订阅、OPML 天然感知不到它；页面用 `withReadLaterFeed(feeds, articles)` 在内存中追加虚拟 Feed（`builtin: true`, `color: '#c96f43'`），`groupFeeds` 会忽略它。
- `savedFolderId` 指向分组 id 或 null；分组被删除时 `deleteFolder` 把这些文章改回 null（未分组），选择器也做兜底。
- 首页正文快照存于 `fullContent*`；`contentHtml` / `contentText` 保留简短摘要，便于全文 / 摘要切换。popup 通过 Readability 在保存后补全正文并调用 `enrichReadLater`；失败时保留链接，阅读器打开时按普通自动全文流程重试。

### 3.3 Folder（`folders` store，keyPath `id`）

```js
{ id: 'folder_xxx', name: '科技', order: 0, createdAt: 1760000000000 }
```

`folderId: null` 表示未分组；UI 用 `UNCATEGORIZED_ID = '__uncategorized__'` 表示“未分组”筛选。

### 3.4 Meta（`meta` store，keyPath `key`）

- `lastRefreshAt`: number
- `lastRefreshSummary`: `{ at, added, updated, failed, duration }`

### 3.5 Settings（`chrome.storage.local` key `settings`）

默认值见 `DEFAULT_SETTINGS`：`theme`（system/light/dark）、`refreshInterval`（分钟，0=仅手动）、`notifyNewArticles`、`markReadOnOpen`、`autoFetchFullText`、`showImages`、`readerFontSize`（15–24）、`sortOrder`（newest/oldest）。

## 4. 核心模块 API

### 4.1 `src/core/utils.js`（已实现）

`uid`, `hashString`, `makeArticleId`, `normalizeUrl`, `isHttpUrl`, `resolveUrl`, `getHostname`, `isSameUrl`, `escapeHtml`, `escapeXml`, `decodeEntities`, `stripHtml`, `normalizeWhitespace`, `truncate`, `estimateReadingTime`, `formatReadingTime`, `formatRelativeTime`, `formatFullDate`, `formatShortDate`, `formatDateTime`, `formatClock`, `colorForString`, `getInitial`, `clamp`, `debounce`, `sleep`, `mapWithConcurrency`, `safeJsonParse`, `formatBytes`。

### 4.2 `src/core/db.js`（已实现）

```js
openDatabase(), closeDatabase(), resetDatabase()
getFeeds(), getFeed(id), saveFeed(feed), saveFeeds(feeds), updateFeed(id, patch), deleteFeed(id)
getFolders(), getFolder(id), saveFolder(folder), updateFolder(id, patch), deleteFolder(id) // 删除分组后其订阅与保存到该分组的稍后阅读文章移入未分组，返回 { movedFeeds, movedLater }
getAllArticles(), getArticle(id), getArticlesByFeed(feedId), getArticlesByIds(ids)
putArticle(article), putArticles(articles), saveFeedWithArticles(feed, articles)
updateArticle(id, patch), bulkUpdateArticles(ids, patch), deleteArticles(ids), deleteArticlesByFeed(feedId)
getUnreadCount(), getStarredCount(), getArticleCount()
getMeta(key), setMeta(key, value), getAllMeta(), clearAllData()
```

- `updateArticle` / `bulkUpdateArticles` 返回更新后的文章或更新数量；`patch` 为普通对象。
- 标记已读：`{ read: 1, readAt: Date.now() }`；未读：`{ read: 0, readAt: 0 }`；收藏：`{ starred: 1/0 }`。
- `deleteFeed` 会同时删除该订阅的文章，返回 `{ deletedArticles }`。
- 测试可使用 `fake-indexeddb/auto` + `resetDatabase()`。

### 4.3 `src/core/selectors.js`（已实现）

```js
computeCounts(feeds, articles, folders?)
// -> { all, unread, starred, read, readLater, byFeed: {...}, byFolder: {...}, laterByFolder: {...} }
// 传入 folders 时，指向已删除分组的订阅计入 __uncategorized__；不传时按 feed.folderId 原样分组。
// 稍后阅读文章按 savedFolderId 计入 byFolder / laterByFolder（虚拟 Feed 不参与分组初始化）。

groupFeeds(feeds, folders)
// -> { folders: [{ ...folder, feeds: [...] }], uncategorized: [...] }
// 自动忽略 READ_LATER_FEED_ID / builtin 虚拟来源。

filterArticles(articles, { view, feedId, folderId, laterFolderId, feeds, folders, query, sort })
// view: 'all' | 'unread' | 'starred' | 'read' | 'read_later'；
// folderId 视图包含该分组的订阅文章 + 保存到该分组的稍后阅读文章；
// laterFolderId 仅供 read_later 视图按保存分组筛选；传入 folders 才能正确筛选“未分组”；返回排序后的新数组。

withReadLaterFeed(feeds, articles) // 有稍后阅读文章时追加虚拟来源；无则原样返回新数组
getReadLaterFeed(articles)
readLaterFolderId(article, folders?) // 解析保存分组，缺失/已删除 → UNCATEGORIZED_ID；非稍后阅读返回 null
getReadLaterGroupName(article, folders) // 分组名或“未分组”

sortArticles(articles, order)
findNeighborArticle(list, currentId, direction) // direction: 1 下一篇 / -1 上一篇；没有则 null
findArticleIndex(list, articleId)
matchesQuery(article, query, feedMap)
```

### 4.4 `src/core/settings.js`（已实现）

`getSettings()`, `saveSettings(patch)`, `onSettingsChanged(cb)`（返回取消函数）, `resetSettings()`。

### 4.5 `src/core/messaging.js`（已实现）

- `sendToBackground(type, payload)`：发送 `{type, payload}`，后台返回 `{ok:true,data}` 时解包为 `data`，否则抛 `Error(message)`。
- `onBackgroundEvent(handler)`：监听后台广播，handler 收到完整消息 `{type:'dataChanged'|'refreshState', payload}`；返回取消函数。
- `openReaderPage(query)`：打开/聚焦阅读器页（`query` 形如 `'?article=...'`）。

### 4.6 后台消息协议（`src/background.js`，lead 实现）

所有请求均返回 `{ ok: true, data }` 或 `{ ok: false, error: '中文错误信息' }`。

| `MSG` | payload | data |
| --- | --- | --- |
| `REFRESH_ALL` | `{ reason?: 'manual'\|'alarm'\|'startup' }` | `{ at, duration, added, updated, failed, feeds:[{feedId,title,added,updated,error}], newArticles:[{id,title,feedId,feedTitle}] }` |
| `REFRESH_FEED` | `{ feedId }` | `{ feedId, added, updated, failed, error, feed }` |
| `PROBE_FEED` | `{ url }` | `{ kind:'feed', feed:{url,title,siteUrl,description,icon}, items:[{title,link,publishedAt,summary}], itemCount }` 或 `{ kind:'candidates', candidates:[{url,title,type}] }` |
| `ADD_FEED` | `{ url, folderId?: string\|null, title?: string }` | `{ feed, added, alreadyExists, needsChoice?: true, candidates?: [...] }`；`needsChoice` 为 true 时未添加，需让用户选择候选源后以候选 URL 重新调用 |
| `IMPORT_OPML` | `{ xml }` | `{ imported, skipped, failed, foldersCreated, errors:[{url,title,error}] }` |
| `EXPORT_OPML` | `{}` | `{ xml, filename }` |
| `SYNC_BADGE` | `{}` | `{ unread }` |
| `GET_REFRESH_STATE` | `{}` | `{ refreshing, lastRefreshAt, lastSummary }` |
| `OPEN_READER` | `{ query?: string }` | `{ opened: true }` |
| `ADD_READ_LATER` | `{ url, title?, folderId?: string\|'__uncategorized__'\|null }` | `{ article, alreadyExists, updated, folderId }`；同一 URL 再次调用只更新标题 / 分组，保留已读 / 收藏 / 正文缓存；不创建 Feed |
| `ENRICH_READ_LATER` | `{ articleId, title?, contentHtml, contentText?, excerpt?, byline?, fetchedAt? }` | `{ article }`；写入 `fullContent*`、摘要、作者、首图、阅读时长；`contentHtml` 为空或文章不存在则报错 |
| `REMOVE_READ_LATER` | `{ articleId }` | `{ removed: true, articleId }`；只允许删除 `feedId === __read_later__` 的文章，删除后同步角标 |

后台广播（`chrome.runtime.sendMessage`，页面通过 `onBackgroundEvent` 监听）：

- `{ type:'dataChanged', payload:{ reason:'refresh'|'add'|'import'|'startup'|'readLater', summary?, action?, articleId?, folderId? } }`：数据有变化，页面应重新读取 DB 并刷新 UI。**注意：后台不要向自己发送导致循环。** `readLater` 的 `action` 为 `added` / `updated` / `enriched` / `removed`。
- `{ type:'refreshState', payload:{ refreshing: boolean } }`：刷新开始/结束，页面可更新刷新按钮状态。

**重要约定**：

- `ADD_FEED` 成功后后台已写入 feed 与初始文章；UI 无需再写。添加失败时不得留下半成品 feed。
- `IMPORT_OPML` 由后台创建分组与订阅并写入文章；返回结果；UI 重新加载数据。
- 删除/编辑订阅、编辑分组、标记已读/收藏由 UI 直接调用 `db.js`，随后调用 `sendToBackground(MSG.SYNC_BADGE)` 同步角标；删除订阅后 UI 应刷新数据。后台刷新时若发现 feed 已被删除，不得再写回。
- `REFRESH_ALL` 内部按有限并发抓取；单个源失败不使整体失败，错误写入 `feed.lastError` 并在结果中返回。
- 后台在 `onInstalled` 时创建定时刷新（按 `refreshInterval`）与右键菜单，并打开欢迎页（`reader.html?welcome=1`）；`onStartup` 时确保定时器存在。
- 定时刷新发现新文章且 `notifyNewArticles` 为 true 时发系统通知（仅一次汇总通知，点击打开阅读器）。
- 角标显示未读总数（>99 显示 `99+`，0 清空）；稍后阅读的未读文章也计入。
- 稍后阅读由 `ADD_READ_LATER` 立即保存链接并发 `dataChanged`（reason `readLater`）；popup 随后在页面侧 `fetchFullText` 提取正文，再发 `ENRICH_READ_LATER`。`REMOVE_READ_LATER` 删除文章并广播。`ENRICH_READ_LATER` 失败时链接已保留，阅读器打开时会按自动全文流程重试。

### 4.7 Feed 解析模块（feed-engine）

#### `src/core/feed-parser.js`

```js
export class FeedParseError extends Error { constructor(message, code) }

/**
 * 解析 RSS 2.0 / Atom 1.0 / RDF (RSS 1.0) / JSON Feed 文本。
 * 自动识别 JSON Feed 与 XML；不负责网络请求。
 * @param {string} text 原始响应文本
 * @param {{ url?: string, contentType?: string, now?: number }} [options]
 * @returns {{ feed: {url,title,siteUrl,description,icon,language}, items: Array<{guid,title,link,author,summary,contentHtml,contentText,publishedAt,image,categories,enclosures}> }}
 * @throws {FeedParseError} 内容不是有效订阅源时抛出中文错误
 */
export function parseFeed(text, options)

/**
 * 从 HTML 中提取 <link rel="alternate"> 订阅源候选。
 * @returns {Array<{url,title,type}>}
 */
export function discoverFeedsFromHtml(html, baseUrl)

/** 粗略判断响应是否像订阅源（用于探测）。 */
export function looksLikeFeed(text, contentType)

/** 判断响应是否像 HTML 页面（用于探测）。 */
export function looksLikeHtml(text, contentType)
```

解析要求：

- 支持 RSS 2.0：`channel.title/link/description/image/url`，`item.title/link/guid/description/pubDate/author/dc:creator/category/enclosure`，优先 `content:encoded` 作为 `contentHtml`，`description` 作为摘要/回退正文。
- 支持 Atom 1.0：`feed.title/link[rel=alternate]/subtitle/icon/logo`，`entry.title/link/updated/published/summary/content/author/name/category`；`content` 优先；`link` 取 `rel="alternate"` 或 `href`。
- 支持 RDF / RSS 1.0：`channel` + `item`（`rdf:about`、`dc:date`、`content:encoded`）。
- 支持 JSON Feed 1.0/1.1：`version` 以 `https://jsonfeed.org/version/` 开头；`items[].id/url/title/content_html/content_text/summary/date_published/date_modified/authors/attachments/image`。
- 标题、链接、作者等去除 HTML 标签并解码实体；`summary` 纯文本，截断约 300 字；`contentText` 纯文本（可截断 20000 字）；`contentHtml` 保留原始 HTML（渲染时净化）。
- 链接/图片相对地址使用 `feed.siteUrl` / `item.link` / 请求 `url` 解析为绝对 http(s) URL；无效则留空。
- `publishedAt` 为毫秒；解析失败时回退 `now`（但保留顺序）。日期支持 RFC 822 / ISO 8601。
- 无 `guid` 时用 `link` 或 `title|publishedAt`；`guid` 仅用于生成稳定文章 ID（后台会用 `makeArticleId`）。
- `image`：优先 `media:content` / `media:thumbnail` / `enclosure[type^=image]` / `itunes:image` / `content` 中第一张图 / `image` 字段；绝对 URL。
- 条目最多返回 `MAX_ITEMS_PER_FETCH`（100）条，按发布时间倒序（无日期保持原始顺序）。
- 错误信息为中文，例如：`返回的内容不是有效的 RSS / Atom 订阅源`、`XML 解析失败：...`。

#### `src/core/opml.js`

```js
export function parseOpml(xml) // -> { title, feeds: [{title, url, siteUrl, folder}], folders: string[] }
export function buildOpml({ feeds, folders, title = '拾光 RSS 订阅' }) // -> string
```

- `parseOpml` 递归 `outline`，收集带 `xmlUrl`（大小写不敏感）的节点；`folder` 取最近一层非订阅 outline 的 `text`/`title`；去重；无有效 URL 的条目跳过。无效 XML 抛中文错误。
- `buildOpml` 生成 OPML 2.0，按分组嵌套；转义 XML；未分组订阅直接放在 body 下；包含 `dateCreated`。

#### `src/core/sanitize.js`

```js
export function sanitizeArticleHtml(html, { baseUrl = '', window: win } = {})
// -> 安全 HTML 字符串（已重写相对链接/图片、懒加载属性、target=_blank、loading=lazy、referrerpolicy=no-referrer）
```

- 使用 `vendor/purify.js`（DOMPurify）。浏览器中 `win` 可省略（默认 `globalThis.window`）；Node 测试传入 jsdom 的 `window`。
- 严格白名单：允许 `p, br, h1-h6, ul, ol, li, blockquote, pre, code, figure, figcaption, img, a, strong, em, b, i, u, s, del, ins, mark, sub, sup, hr, table, thead, tbody, tfoot, tr, th, td, caption, dl, dt, dd, span, div, section, article, details, summary, video, audio, source, picture`；禁止 `script, style, iframe, object, embed, form, input, button, textarea, select, link, meta, base, svg, math` 等。
- 允许属性：`href, src, alt, title, colspan, rowspan, start, reversed, datetime, cite, lang, dir, width, height, controls, poster, preload, loop, muted, playsinline` 等；**禁止 `style`、`id`、所有 `on*`、`srcset`（直接移除或重写后移除）**。
- `class` 仅允许出现在 `<code>` / `<pre>` 上，且只保留匹配 `language-*` / `lang-*` 的语言提示（如 `language-javascript`），其余 class 一律剥离；供 highlight.js 识别语言，同时避免 class 注入。
- 链接：仅允许 `http:`, `https:`, `mailto:`；`javascript:` 等一律移除；添加 `target="_blank" rel="noopener noreferrer nofollow"`。
- 图片：仅允许 `http:`, `https:`, `data:image/...`；懒加载属性 `data-src, data-original, data-lazy-src, data-actualsrc, data-url, data-echo` 回退为 `src`；设置 `loading="lazy" decoding="async" referrerpolicy="no-referrer"`；去掉 1x1 跟踪像素（宽高 <= 1 且含 tracking 特征可移除）。
- 去掉空段落、空链接；保留代码块文本。
- 无 `baseUrl` 时保留相对地址（或移除）；有 `baseUrl` 时全部解析为绝对地址。

#### `src/core/extract.js`

```js
export function extractArticle(html, url, { document: doc, window: win } = {})
// -> { title, contentHtml, contentText, excerpt, byline, siteName, length, readingTime, ok }
```

- 使用 `vendor/readability.js` 的 `Readability` 提取正文；`doc` 缺省时在浏览器用 `new DOMParser().parseFromString(html, 'text/html')`；Node 测试可传入 jsdom `document`（需设置 `documentURI` 或传入 url 后处理）。
- 提取后调用 `sanitizeArticleHtml(content, { baseUrl: url, window: win })` 净化并重写链接/图片。
- `contentText` 为纯文本，`length` 为文本长度；`readingTime` 用 `estimateReadingTime`。
- 提取失败/内容过短时返回 `ok: false` 与友好错误（不抛异常），保留 `title` 尽量从 `<title>` / `og:title` / `h1` 获取。
- 若 Readability 内容为空，可回退到 `article`/`main`/`.post-content`/`.entry-content` 等选择器；再不行则 `ok:false`。

#### `src/core/fulltext.js`

```js
export class FullTextError extends Error { constructor(message, code) }
export async function fetchFullText(url, { fetchImpl = fetch, timeoutMs = FULLTEXT_TIMEOUT_MS, document: doc, window: win } = {})
// -> { ok:true, title, contentHtml, contentText, excerpt, byline, siteName, length, readingTime, fetchedAt, url }
// 失败抛 FullTextError（中文错误），UI 捕获后回退到订阅源正文。
```

- 只允许 http/https；`fetch` 带 `Accept: text/html,application/xhtml+xml`，超时中止；响应非 2xx / 非 HTML / 超过 5MB 时抛出清晰错误。
- 调用 `extractArticle`；`ok:false` 时抛 `FullTextError('没有提取到可读的正文，可能页面需要登录或由脚本渲染')`。

**feed-engine 测试要求**：`tests/unit/feed-parser.test.js`, `opml.test.js`, `sanitize.test.js`, `extract.test.js`。至少覆盖 RSS 2.0、Atom、RDF、JSON Feed、CDATA、相对链接、日期、缺失字段、恶意 HTML（script/onerror/javascript: URL）净化、Readability 正文提取、OPML 往返。测试命令 `npm test`（Node 内置 test runner）。使用 `jsdom` 构造 DOM。

## 5. 阅读器页面（reader-ui）

### 5.1 布局

- 根容器 `#app`，全视口高度 `100vh`，`display:grid`：
  - 左侧 `aside.sidebar`（深森林绿，256px）：品牌区、主导航、分组/订阅列表、底部设置与状态。
  - 中间 `main.reader-pane`（米白纸张，自适应）：阅读工具栏 + 文章内容 / 空状态 / 欢迎引导。文章栏在阅读区内水平居中，版心最大 1010px（正文 780–906px）。
  - 右侧 `section.article-list-pane`（暖白，300px）：列表头部（当前视图标题、数量、刷新、更多操作）、搜索框、文章列表。
  - **布局目的**：侧栏在左、列表在右，使文章栏尽量贴近视口中心（1440–2560px 下与视口中心约 22px 偏移）。窄屏时列表仍按原逻辑变为抽屉/全宽。
  - 阅读区排版参考 Typora 的 **Pixyll** 主题：Merriweather Light 正文、Lato Bold 标题、`#333` 墨色、`#463F5C` 链接、斜体灰边引用、灰字等宽代码、通栏细线表格；字体位于 `assets/fonts/`。
- 响应式：
  - 宽度 > 1180px：三栏并排（侧栏 256px、阅读区自适应、右侧列表 300px）。
  - 1021–1180px：侧栏 232px、右侧列表 300px、阅读区自适应（文章标题字号随视口收缩）。
  - ≤ 1020px：侧栏变为抽屉（默认隐藏，列表头部有菜单按钮打开，遮罩点击关闭）；右侧列表收窄为 300px，列表排序文字隐藏。
  - ≤ 760px：列表全宽；选中文章后阅读区以全屏覆盖（`#app.is-reading`），阅读工具栏显示返回按钮。
- 阅读区文章栏水平居中；版心最大宽度 1010px（正文 780–906px），留白对称；文章标题 Lato Bold 34–48px；正文 `var(--reader-font-size)`，Merriweather Light / 宋体，行高 1.8。
- 所有交互元素有 hover/active/focus-visible 状态；按钮有 aria-label 或可见文字。

### 5.2 状态与行为

- 启动加载：并行读取 `getFeeds()`, `getFolders()`, `getAllArticles()`, `getSettings()`, `getMeta('lastRefreshAt')`；展示加载骨架或占位，随后渲染。
- 当前视图状态：`view`（all/unread/starred/read）、`feedId`、`folderId`、`query`、`sort`、`selectedArticleId`、`fullTextMode`（'full'|'feed'）、`fullTextLoading`、`fullTextError`、`settings`、`refreshing`。
- 侧栏导航：全部文章（总数）、稍后阅读（保存总数）、未读（未读数）、收藏（收藏数）、已读（已读数）；点击切换 view 并清空 feed/folder/laterFolder 选择。
- 分组/订阅：使用 `groupFeeds(feeds, folders)`（自动忽略虚拟的稍后阅读源）；分组可折叠（默认展开），显示未读数（含保存到该分组的稍后阅读）；点击分组筛选该分组文章（订阅文章 + 保存到该分组的稍后阅读文章）；点击订阅筛选该订阅文章。当前选中项高亮。
- 稍后阅读分组行：侧栏每个有保存页的分组（及“未分组”）下追加一行 `later-group-item`（带 `data-folder-id`，图标为书签，计数为保存总数），点击只查看该分组的稍后阅读文章；选中时 `state.view='read_later'`、`state.laterFolderId=folderId`。普通分组行下无保存页时不显示该行；即使分组没有订阅、只有保存页，分组行仍显示。
- 订阅行悬停/聚焦显示 `⋯` 菜单：编辑订阅、立即刷新、删除订阅。分组行显示 `⋯`：重命名、删除分组。分组标题旁 `+` 新建分组。
- 添加订阅：侧栏顶部/底部「添加订阅」按钮打开 `add-feed-modal`。
  - 输入 URL（支持 RSS/Atom/JSON Feed 地址或网站地址）→ 点击「检测订阅源」/回车 → `PROBE_FEED`。
  - 若 `kind === 'candidates'`：展示候选列表，点击某一项再次 `PROBE_FEED` 该 URL；随后展示预览。
  - 若 `kind === 'feed'`：展示预览卡片（标题、站点、描述、文章数、前 3 条标题）；选择分组（现有分组、未分组、新建分组）；点击「订阅」→ `ADD_FEED`。
  - `ADD_FEED` 返回 `needsChoice` 时展示候选；`alreadyExists` 时提示「已经订阅过这个源」并关闭/聚焦已有订阅。
  - 成功后关闭弹窗、重新加载数据、选中新订阅或全部文章、toast「已订阅《标题》，共 N 篇文章」。
  - 失败时在弹窗内显示清晰错误，不关闭弹窗，允许修改 URL 重试。
  - 推荐订阅（`SUGGESTED_FEEDS`）：空状态与添加弹窗中展示，点击后预填 URL 并自动探测。
  - 支持新建分组（输入名称，保存到 `folders`，`order` 递增）。
- 导入/导出 OPML：
  - 文件选择 `<input type="file" accept=".opml,.xml,text/xml,text/x-opml">`；读取文本 → `IMPORT_OPML`；展示结果 toast（导入 N 个，跳过重复 M 个，失败 K 个）；失败时列出错误摘要。
  - 导出 → `EXPORT_OPML` → Blob 下载（文件名如 `shiguang-rss-YYYYMMDD.opml`）。
  - 入口：添加弹窗底部、管理订阅弹窗、设置弹窗。
- 搜索：输入框防抖（~180ms）过滤当前范围（view + feed/folder）；匹配标题、摘要、正文、作者、订阅名；清空按钮；无结果空状态。
- 排序：最新/最早切换（设置项 `sortOrder` 持久化）。
- 刷新：
  - 列表头部刷新按钮：`REFRESH_ALL`；加载时旋转，禁用重复点击；完成后重新加载数据并 toast（「已更新：新增 N 篇」/「已是最新」/失败提示）；`GET_REFRESH_STATE` 初始化状态；监听 `refreshState` 更新按钮。
  - 监听 `dataChanged`：后台自动刷新后重新加载数据；若当前文章仍存在则保持选中并刷新内容；若正在阅读且用户未修改，不强行滚动；toast 提示新增数量（避免与自身手动刷新重复提示可由实现自行处理）。
- 文章列表：
  - 使用 `filterArticles`；每项显示未读圆点、标题（未读加粗）、摘要 2 行、订阅名、相对时间、可选缩略图、收藏星标指示；当前选中项高亮；已读文章标题/摘要降低对比度。
  - 点击文章：设置 `selectedArticleId`，若 `markReadOnOpen` 且未读 → 更新 DB 为已读并同步计数/角标；重新渲染列表与阅读区；滚动阅读区到顶部；窄屏加 `is-reading`。
  - 键盘 `j/k`：下一篇/上一篇；没有选中时 `j` 选第一篇、`k` 选最后一篇；选择时按 `markReadOnOpen` 处理；到达边界不循环（可 toast 或忽略）。
  - 列表为空时显示空状态（区分无订阅 vs 当前筛选无文章 vs 搜索无结果），提供「添加订阅」或「清除搜索」按钮。
  - 「全部标为已读」：作用于当前筛选后的列表中的未读文章；`bulkUpdateArticles(ids, {read:1, readAt: Date.now()})`；toast「已将 N 篇标为已读」+「撤销」按钮（恢复为未读）；无未读时禁用或提示。
- 阅读区：
  - 空状态：没有选中文章时显示优雅的引导（品牌/提示「选一篇文章，开始阅读」/快捷键提示）；无订阅时显示欢迎 onboarding（见下）。
  - 选中文章：显示订阅名（带颜色圆点；稍后阅读显示「稍后阅读 · 分组名」）、标题、作者（如有）、发布日期、阅读时长、收藏按钮、已读/未读切换按钮、打开原文按钮、字号 A-/A+、主题切换按钮（浅色/深色/跟随系统循环或下拉）、返回列表按钮（窄屏）。稍后阅读文章额外显示「移除」按钮，点击经确认弹窗后调用 `REMOVE_READ_LATER`，删除本地文章并自动打开相邻文章（若正在阅读）。
  - 正文渲染：若有 `fullContentHtml` 且 `fullTextMode==='full'` 用全文；否则用 `sanitizeArticleHtml(article.contentHtml || '<p>'+escape(article.summary)+'</p>', {baseUrl: article.link})`。渲染后给图片绑定 error 处理（隐藏坏图）；给链接确保 target/rel；对 `pre > code` 调用 `vendor/highlight.js` 的 `highlightElement` 做语法高亮（优先 `language-*` 提示，无提示时自动识别；自动识别置信度过低则恢复纯文本），设置 `pre[data-lang]` 显示语言标签；可对长代码块跳过自动识别。
  - 全文提取：
    - 若 `settings.autoFetchFullText` 且当前无 `fullContentHtml` 且 `contentText.length < FULLTEXT_MIN_LENGTH` 且 `article.link`：打开后自动调用 `fetchFullText(article.link)`；显示「正在提取全文…」轻量状态；成功后写入 DB（`fullContentHtml/Text/Title/Byline/FetchedAt/Error:''`），切换到全文并重渲染；失败则保留订阅源内容并显示温和提示（toast 或正文上方提示），写入 `fullContentError`，本次会话不无限重试。
    - 手动按钮：有全文缓存时显示「查看摘要 / 查看全文」切换；无缓存时显示「提取全文」（或「重新提取」）。失败时 toast 错误。
    - 若 `settings.autoFetchFullText` 为 false，不自动请求，只显示按钮。
    - 全文加载中禁用重复触发；切换文章时忽略过期请求结果（用 request token 或检查 selectedArticleId）。
  - `showImages === false`：阅读区正文隐藏图片（CSS 类），顶部可提示？不必。
  - 字号：A-/A+ 调整 `settings.readerFontSize`（15–24），持久化并应用到正文（`--reader-font-size`）；到达边界禁用。
  - 主题：按钮循环 system → light → dark 或弹出菜单；调用 `applyTheme` + `saveSettings({theme})`；监听系统主题变化（`watchSystemTheme`）并更新；`onSettingsChanged` 同步其他页面修改。
  - 收藏/已读操作：更新 DB 后同步内存状态、列表、计数、角标；在「收藏」视图取消收藏或在「未读」视图标为已读后，文章可能从当前列表消失：若当前文章不再匹配，优先选择原位置相邻文章（不自动标记已读）或清空阅读区；列表为空时显示对应空状态。**注意**：自动选择相邻文章时不要再次自动标已读。
  - 打开原文：`chrome.tabs.create({url: article.link})`（仅 http/https）。
- 管理订阅弹窗 `manage-feeds-modal`：按分组列出全部订阅；每行显示头像、标题、URL 主机名、未读数、最近刷新时间/错误；操作：刷新、编辑、删除；底部/顶部：添加订阅、导入 OPML、导出 OPML。无订阅时引导添加。
- 编辑订阅弹窗：标题、分组（含新建）；保存调用 `updateFeed`；同步 UI；若标题/分组变化，侧栏与列表立即更新。URL 只读展示。
- 删除订阅确认：说明会删除该订阅及 N 篇文章；确认后 `deleteFeed`、清空选中（若属于该订阅）、重新加载、同步角标、toast。取消不操作。
- 设置弹窗：外观（跟随系统/纸感浅色/夜读深色）、自动刷新间隔、新文章通知、打开即标记已读、自动提取全文、显示文章图片、默认排序、字号；OPML 导入/导出；清空全部数据（二次确认；`clearAllData` + 清空设置？保留设置，提示保留偏好）；快捷键列表；版本信息。
- 快捷键弹窗：展示 `KEYBOARD_SHORTCUTS`；`?` 打开；Esc 关闭。
- 键盘：`j/k/m/s/o/r///?/Esc`；在 input/textarea/select/contenteditable 聚焦时不触发单键快捷键（Esc 仍可关闭弹窗/清空搜索）；`/` 聚焦搜索；`Esc` 依次关闭弹窗、退出搜索/窄屏阅读；`?` 打开快捷键。
- Toast：`#toast-region`，支持 success/error/info、自动消失（约 3.5s）、可带一个操作按钮（撤销）；同时最多显示 3 条；使用 `aria-live="polite"`。
- 弹窗通用：打开时焦点进入弹窗，Esc/遮罩/关闭按钮关闭，关闭后焦点回到触发按钮；打开时锁定背景滚动（可选）；同一时间只打开一个弹窗。
- URL 参数：`article=<id>` 选中文章；`view=all|unread|starred|read|read_later`；`feed=<id>`；`folder=<id>`（`view=read_later` 时作为稍后阅读分组筛选）；`add=<url>` 打开添加弹窗并自动探测（`add=1` 时只打开弹窗）；`manage=1` 打开管理订阅；`settings=1` 打开设置；`welcome=1` 空状态欢迎。
- 空状态 / onboarding：
  - 无订阅时：阅读区显示欢迎 hero：品牌标志、标题（例如「把世界，收进一个安静的角落」）、说明、主按钮「添加第一个订阅」、次按钮「导入 OPML」、推荐订阅卡片（来自 `SUGGESTED_FEEDS`，点击预填并探测）；列表区显示简洁引导。
  - 有订阅但当前视图无文章：列表区空状态（文案来自 `VIEW_META` 或搜索无结果），阅读区显示选中提示或保持空状态。
- 顶部/底部状态：显示最近更新时间（如「刚刚更新」）；可在侧栏底部或列表头部展示。

### 5.3 必须提供的 `data-testid`

QA 依赖以下选择器（其他可自行增加）：

- 根：`reader-app`
- 侧栏：`sidebar`、`nav-all`、`nav-read-later`、`nav-unread`、`nav-starred`、`nav-read`、`add-feed-btn`、`manage-feeds-btn`、`settings-btn`、`sidebar-toggle`、`feed-item`（每个订阅行带 `data-feed-id`）、`folder-item`（带 `data-folder-id`）、`later-group-item`（带 `data-folder-id`，稍后阅读分组快捷行）、`new-folder-btn`
- 列表：`article-list`、`article-item`（带 `data-article-id`）、`list-title`、`search-input`、`search-clear`、`refresh-btn`、`mark-all-read-btn`、`sort-btn`、`list-empty`
- 阅读区：`reader-pane`、`article-title`、`article-content`、`article-feed`、`article-date`、`article-reading-time`、`star-btn`、`read-toggle-btn`、`remove-later-btn`（仅稍后阅读文章显示）、`open-original`、`fulltext-btn`、`font-decrease`、`font-increase`、`theme-toggle`、`back-to-list`、`reader-empty`、`onboarding`、`onboarding-add-btn`、`onboarding-import-btn`、`suggestion-item`（带 `data-suggestion-id`）
- 添加弹窗：`add-feed-modal`、`feed-url-input`、`probe-feed-btn`、`feed-candidates`、`candidate-item`、`feed-preview`、`feed-folder-select`、`confirm-add-feed`、`add-feed-error`、`add-feed-close`、`add-modal-import-btn`、`new-folder-inline`（可选）
- 管理弹窗：`manage-feeds-modal`、`manage-feed-row`（带 `data-feed-id`）、`manage-add-btn`、`manage-import-btn`、`manage-export-btn`、`manage-feed-edit`、`manage-feed-delete`、`manage-feed-refresh`、`manage-modal-close`
- 编辑订阅：`edit-feed-modal`、`edit-feed-title`、`edit-feed-folder`、`edit-feed-save`、`edit-feed-cancel`
- 确认弹窗：`confirm-modal`、`confirm-ok`、`confirm-cancel`、`confirm-title`、`confirm-message`
- 设置弹窗：`settings-modal`、`setting-theme`、`setting-refresh-interval`、`setting-notify`、`setting-mark-read`、`setting-auto-fulltext`、`setting-show-images`、`settings-import-btn`、`settings-export-btn`、`settings-clear-btn`、`settings-close`
- 快捷键弹窗：`shortcuts-modal`、`shortcuts-close`
- 其他：`toast-region`、`toast`、`opml-file-input`（可隐藏）、`loading-skeleton`、`add-folder-modal`（若实现新建分组弹窗，可复用 confirm 或独立）

QA 会以这些 testid 编写端到端测试；如某个 testid 确实不合理，先沟通再调整。

## 6. 弹窗页面（popup-ui）

- 尺寸约 380px 宽；高度随内容（约 520–600px）；使用 `tokens.css` 与 `popup.css`；主题跟随 `settings.theme` 与系统。
- 结构：
  - 顶部深森林绿品牌区：logo + “拾光 RSS” + 主题切换/设置入口；展示未读总数（大数字）与订阅数；刷新按钮（旋转状态）。
  - **稍后阅读卡片**（`popup-later-card`，最近未读列表上方）：
    - 通过 `chrome.tabs.query({active:true,currentWindow:true})` 读取当前标签页 URL / 标题；仅 http/https 可保存。直接以普通页面打开 popup 时活动标签是扩展页，卡片显示不可用状态并给出提示；窗口重新获得焦点时重新读取（便于调试与截图）。
    - 分组件：标题（当前页面标题）、域名、分组下拉（第一项固定为「未分组」，随后为按 order / 名称排序的分组）、按钮、提示行。
    - 默认选中「未分组」；若当前 URL 已在稍后阅读中，默认选中其已保存分组，按钮显示「已加入稍后阅读」（禁用，正文已缓存时）/「保存正文」（未缓存时，可重试补全）；改选其他分组后按钮变为「更新分组」。
    - 点击保存：先调用 `ADD_READ_LATER` 立即落库（不阻塞于正文提取），成功后 `loadData` 并 toast；随后调用 `fetchFullText(url, {timeoutMs:12000})` 提取正文，再调用 `ENRICH_READ_LATER` 保存快照。提取失败只保留链接，提示「正文将在打开文章时自动提取」，阅读器打开时按普通自动全文流程重试。
    - 状态文案：正在保存… / 保存正文… / 已加入稍后阅读 / 更新分组 / 保存正文；`data-state` 取 `loading | unavailable | ready | saved | move` 供测试与样式使用。
  - 最近未读列表（最多 5 篇）：未读圆点、标题（2 行）、订阅名 + 相对时间；稍后阅读文章也会出现在最近未读中，来源显示「稍后阅读」；点击用 `chrome.tabs.create` 打开 `reader.html?article=<id>`；无未读时显示「今天的文章都读完了」或最近文章；无订阅时显示引导。
  - 快捷操作：主按钮「打开阅读器」；「添加订阅」（打开 `reader.html?add=1`）；「管理订阅」（`reader.html?manage=1`）；「订阅当前页面」（用 `chrome.tabs.query({active:true,currentWindow:true})` 获取当前标签 URL；仅 http/https；打开 `reader.html?add=<encoded>`；若拿不到 URL 则 toast 提示；需要 `activeTab` 权限，已配置）。底部显示最近更新时间。
  - 监听 `dataChanged` 事件并刷新；刷新按钮调用 `REFRESH_ALL`；完成后更新；错误 toast。
- 必须的 `data-testid`：`popup`、`popup-unread-count`、`popup-feed-count`、`popup-refresh-btn`、`popup-article-list`、`popup-article-item`（带 `data-article-id`）、`open-reader-btn`、`popup-add-feed-btn`、`popup-manage-btn`、`popup-subscribe-tab-btn`、`popup-theme-btn`、`popup-empty`、`popup-toast`；稍后阅读：`popup-later-card`、`popup-later-page-title`、`popup-later-page-host`、`popup-later-folder`、`popup-later-add-btn`、`popup-later-hint`。
- 不允许内联脚本/事件；所有动态文本用 `textContent`；打开链接前校验 http/https。

## 7. 视觉与交互规范

- 使用 `src/ui/tokens.css` 中的 CSS 变量，不要硬编码主色；浅色/深色都要检查对比度。
- 图标使用 `src/ui/icons.js` 的 `icon(name, {size, strokeWidth})`；品牌标志用 `assets/logo-mark.svg`。
- 按钮：
  - 主按钮：`background: var(--accent); color: var(--accent-contrast);` 圆角 `var(--radius-md)`，hover 变深/变亮，带轻微上浮或阴影。
  - 次按钮：透明/浅底 + 边框 `var(--border)`，hover `var(--bg-hover)`。
  - 图标按钮：36–40px 方形圆角，hover 浅底；tooltip 用 `title`/`aria-label`。
- 过渡克制（140–220ms），避免夸张动画；尊重 `prefers-reduced-motion`（tokens 已处理）。
- 字体：阅读区参考 Pixyll——正文 Merriweather Light（中文回退 STSong / SimSun），文章标题与正文小标题 Lato Bold（中文回退系统黑体）；UI 无衬线；时间/数字可用 `font-variant-numeric: tabular-nums`。
- 阅读区正文样式需覆盖：`h1-h6`、`p`、`a`、`blockquote`、`pre/code`、`ul/ol/li`、`img`、`figure/figcaption`、`table`、`hr`、`strong/em`；图片圆角、居中、带说明；代码块横向滚动；表格可横向滚动；避免超长 URL 溢出。
- 深色模式下图片可加轻微亮度/对比调整；不要反色。
- 空状态与 onboarding 应有设计感（可以使用 CSS 绘制的装饰、品牌色块、SVG 插图），不要只放一行灰字。
- 不要使用外部字体、CDN、远程图片作为 UI 装饰（文章内容图片除外）；扩展必须离线可用。
- 所有用户可见文案为中文（文章内容/标题除外）。

## 8. 测试与验收

- `npm test`：Node 单元测试（`scripts/run-tests.mjs` 在当前进程依次加载 `tests/unit/*.test.js`，覆盖 feed-engine、utils、selectors、db、background 消息链路等；在 Windows 沙箱下也可运行，无需 `node --test` 子进程）。
- `npm run test:e2e`：Playwright 启动本地 mock RSS 服务与 Chromium（`%LOCALAPPDATA%\ms-playwright\chromium-1208\chrome-win64\chrome.exe`），加载扩展根目录；验证：
  1. 首次安装打开欢迎页 / 空状态；
  2. 添加订阅（网站自动发现 + 直接 RSS 地址），预览并订阅；
  3. 列表显示文章、未读数/角标；点击文章阅读，自动标记已读；
  4. 收藏、标记未读、搜索、筛选、全部标为已读（撤销）；
  5. 全文提取（mock 文章页）；
  6. 刷新新增文章（服务端新增条目后刷新）；
  7. 分组创建、编辑订阅、删除订阅；
  8. OPML 导出/导入；
  9. 设置（主题、字号、刷新间隔）、持久化刷新后仍生效；
  10. 弹窗页面（通过直接打开 `popup.html` 或扩展 action）核心操作；
  11. 代码块语法高亮（highlight.js token、语言标签与颜色差异）；
  12. 稍后阅读（popup 模拟活动文章页 → 默认未分组 / 选择分组保存 → 正文缓存 → 阅读器分组视图与移除确认）；
  13. 响应式（窄屏返回列表）与深色主题截图；
  14. 无控制台错误 / 无未捕获异常。
- 截图保存到 `docs/screenshots/`：`01-onboarding.png`、`02-reader-light.png`、`03-reader-dark.png`、`04-add-feed-modal.png`、`05-manage-feeds.png`、`06-settings.png`、`07-popup.png`、`08-mobile.png`、`09-code-highlight.png`、`10-read-later.png` 等（QA 负责，尽量 1440×900 或合适尺寸）。
- 最终验收由 lead 执行：`npm test`、`npm run test:e2e`、检查 git diff、README 完整性。

## 9. 已知环境注意事项

- 工作区沙箱下 `esbuild` 与 Playwright 启动子进程可能报 `spawn EPERM`；运行 `npm run vendor`、`npm run test:e2e`、`npm run screenshots` 需要 `danger-full-access` 审批（lead/QA 运行）。
- 网络访问可能受限；E2E 必须使用本地 mock 服务器，不依赖外网。`SUGGESTED_FEEDS` 仅作为真实使用时的推荐，测试不依赖它们可访问。
- 扩展加载目录：仓库根目录（`manifest.json` 在根）。`node_modules/`、`tests/` 等会被 Chrome 忽略。
- 修改 vendor 依赖后运行 `npm run vendor`；vendor 已生成并提交，通常无需重跑。
- 控制台日志：生产代码避免 `console.log` 噪音；错误可 `console.warn`/`console.error`，但 E2E 不应出现未捕获错误。
