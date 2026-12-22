# 拾光 RSS · 沉浸式文章阅读器

> 把世界，收进一个安静的角落。

一个可以直接加载到 Google Chrome 的 Manifest V3 扩展：**管理 RSS 订阅、自动更新文章、在舒适的三栏阅读界面里读完每一篇好内容**。数据全部保存在本地，不依赖账号、服务器或任何在线服务。

![拾光 RSS 阅读器](docs/screenshots/02-reader-light.png)

## ✨ 功能

### 订阅管理

- **添加订阅**：粘贴 RSS / Atom / JSON Feed 地址，或直接输入网站首页，自动发现 `<link rel="alternate">` 订阅源；支持候选源选择、订阅预览、选择或新建分组。
- **分组管理**：创建、重命名、删除分组；删除分组时订阅自动移入「未分组」，不会丢失。
- **订阅管理**：编辑标题与分组、立即刷新单个订阅、删除订阅（同时清理其文章）；展示每个订阅的未读数、最近更新与错误状态。
- **OPML 导入 / 导出**：兼容常见 RSS 阅读器的 OPML 2.0 文件，导入时自动建分组、跳过重复订阅，并汇总失败原因。
- **推荐订阅**：首次使用可从精选的中文 / 英文站点一键开始；也可以从 popup「订阅当前页面」或右键菜单「用拾光 RSS 订阅此页」快速订阅。
- **订阅当前页面**：popup 与右键菜单均可把当前标签页交给扩展自动发现 RSS 源。

### 更新与提醒

- **自动刷新**：后台 Service Worker 按设置间隔（15 分钟 / 30 分钟 / 1 小时 / 3 小时 / 仅手动）抓取全部订阅，使用 `chrome.alarms`，浏览器重启后依然生效。
- **手动刷新**：阅读器与 popup 均可一键刷新；单个订阅可单独刷新。
- **智能去重**：基于订阅源 + guid / 链接生成稳定文章 ID；刷新只更新内容，**保留已读、收藏与已提取的全文缓存**。
- **条件请求**：保存并发送 `ETag` / `Last-Modified`，支持 304，减少流量。
- **实时同步**：后台刷新完成后，已打开的阅读器与 popup 自动更新；popup 角标显示未读总数（超过 99 显示 `99+`）。
- **新文章通知**：后台定时刷新发现新文章时发送汇总系统通知，点击直达阅读器；可在设置中关闭。
- **错误隔离**：单个订阅失败不会影响其他订阅，错误信息保留在订阅上，便于排查。

### 阅读体验

- **居中三栏布局**：深森林绿订阅侧栏在左、米白纸张阅读区居中、暖白文章列表在右；文章栏在 1440–2560px 宽度下与视口中心仅约 22px 偏移，窄屏自动切换为抽屉与全屏阅读。
- **Pixyll 风格排版**：参考 Typora 的 Pixyll 主题——正文使用 Merriweather Light（中文宋体）与 1.8 行高、`#333` 墨色；标题使用 Lato Bold；链接为 `#463F5C` 下划线；引用为斜体 + 5px 灰边；代码块为灰字等宽 + 细实线边框；表格通栏、无底色、深色横线；正文版心 780–906px、居中排布、图片直角自然宽度，宽屏阅读更接近 Typora。
- **代码语法高亮**：内置 highlight.js（离线打包，覆盖 JavaScript / TypeScript / Python / Bash / JSON / HTML / CSS / Go / Rust / SQL / YAML 等 21 种常用语言）；识别 `language-*` / `lang-*` 提示，没有提示时自动检测，低置信度则保持纯文本；代码块右上角显示语言标签，配色与 Pixyll 暖纸 / 深色主题分别适配。
- **专注阅读**：约 780–906px 版心、舒适行高、代码块横向滚动、表格自适应、深浅主题。
- **全文提取**：订阅源只提供摘要时，自动（可关闭）或手动抓取原文页面并用 Mozilla Readability 提取正文；结果缓存到本地，离线也能读；失败时回退到订阅源内容。
- **安全净化**：所有订阅源与全文 HTML 都经过 DOMPurify 严格白名单净化，移除脚本、内联样式、事件处理器、`javascript:` 链接等，并重写相对链接 / 懒加载图片。
- **阅读控制**：字号 A- / A+（15–24px，持久化）、主题切换（跟随系统 / 纸感浅色 / 夜读深色）、收藏、已读 / 未读切换、打开原文、全文 / 摘要切换、隐藏图片。
- **搜索与筛选**：按全部 / 未读 / 收藏 / 已读筛选，按订阅或分组过滤，跨标题、摘要、正文、作者与订阅名搜索；支持最新 / 最早排序。
- **全部标为已读**：一键清理当前列表的未读，并提供「撤销」。
- **键盘快捷键**：`J/K` 切换文章、`M` 已读/未读、`S` 收藏、`O` 打开原文、`R` 刷新、`/` 搜索、`?` 查看帮助、`Esc` 关闭。
- **细节**：空状态 / 欢迎引导、加载骨架、toast 提示、焦点样式、`prefers-reduced-motion` 支持。

### 弹窗

点击工具栏图标即可查看未读总数、最近未读文章，快速刷新、打开阅读器、添加 / 管理订阅、订阅当前页面、切换主题。

## 📸 界面预览

| 欢迎 / 空状态 | 添加订阅 |
| --- | --- |
| ![欢迎页](docs/screenshots/01-onboarding.png) | ![添加订阅](docs/screenshots/04-add-feed-modal.png) |

| 夜读模式 | 订阅管理 |
| --- | --- |
| ![夜读模式](docs/screenshots/03-reader-dark.png) | ![订阅管理](docs/screenshots/05-manage-feeds.png) |

| 设置 | 弹窗 |
| --- | --- |
| ![设置](docs/screenshots/06-settings.png) | ![弹窗](docs/screenshots/07-popup.png) |

| 浅色阅读 | 窄屏阅读 |
| --- | --- |
| ![浅色阅读](docs/screenshots/02-reader-light.png) | ![窄屏阅读](docs/screenshots/08-mobile.png) |

![代码块语法高亮](docs/screenshots/09-code-highlight.png)

> 截图由 `npm run screenshots` 基于本地 mock 数据与真实 Chromium 生成，不依赖外网；图片素材为内联 SVG，见 `tests/e2e/mock-media.mjs`。

## 🚀 安装

**环境要求**：Google Chrome 116 或更高版本（也兼容 Chromium / Edge 等 Chromium 内核浏览器）。

1. 下载或克隆本仓库到本地。
2. 打开 `chrome://extensions`。
3. 打开右上角 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选择本仓库根目录（即包含 `manifest.json` 的目录）。
5. 安装后会自动打开「拾光 RSS」欢迎页；建议在扩展菜单里把拾光 RSS **固定到工具栏**。

> 也可以运行 `npm run package` 生成 `release/shiguang-rss-v1.0.0.zip`，解压后加载解压目录。扩展运行不依赖 `node_modules`，无需构建即可加载根目录。

首次使用可以：

- 点击「添加第一个订阅」，粘贴一个 RSS 地址（例如 `https://sspai.com/feed`），或直接粘贴站点首页让扩展自动发现；
- 点击推荐订阅卡片一键探测；
- 在设置 / 订阅管理中导入已有的 OPML 文件。

## 🧭 使用指南

### 添加订阅

1. 点击侧栏「添加订阅」。
2. 输入 RSS / Atom / JSON Feed 地址，或网站首页，点击「检测订阅源」。
3. 若页面包含多个订阅源，会列出候选供你选择；检测成功后会展示订阅标题、站点、描述与最近文章预览。
4. 选择分组（或新建分组），点击「订阅」。
5. 订阅成功后会立即抓取最近文章并显示在列表中。

### 阅读与整理

- 点击左侧「全部文章 / 未读 / 收藏 / 已读」或某个分组 / 订阅，切换文章范围。
- 点击文章即可阅读；默认会在打开时标为已读（可在设置中关闭）。
- 阅读区顶部可以收藏、切换已读状态、打开原文、调整字号、切换主题、提取 / 切换全文。
- 未读文章在列表中有陶土色圆点，标题加粗；已读文章会降低对比度。
- 使用 `M` 切换已读 / 未读，`S` 收藏，`J/K` 连续阅读。
- 列表头部的「全部标为已读」只影响当前筛选范围，并支持撤销。

### 更新

- 侧栏 / 列表头部的刷新按钮可随时手动刷新全部订阅。
- 自动刷新间隔在「设置」中调整；设为「仅手动刷新」可关闭后台定时抓取。
- 后台刷新完成后，阅读器会提示新增文章数并自动刷新列表。

### 管理订阅与数据

- 侧栏「管理订阅」可查看全部订阅、编辑标题 / 分组、单源刷新、删除订阅、导入 / 导出 OPML。
- 「设置」中可调整主题、刷新间隔、通知、阅读偏好，导入 / 导出 OPML，或清空全部数据（订阅、文章、分组；设置会保留）。
- 所有数据保存在本机 IndexedDB（`shiguang_rss`）与 `chrome.storage.local`；卸载扩展或清空数据会删除。

## ⌨️ 快捷键

| 按键 | 操作 |
| --- | --- |
| `J` | 下一篇 |
| `K` | 上一篇 |
| `M` | 标记已读 / 未读 |
| `S` | 收藏 / 取消收藏 |
| `O` | 打开原文 |
| `R` | 刷新全部订阅 |
| `/` | 聚焦搜索框 |
| `?` | 打开快捷键帮助 |
| `Esc` | 关闭弹窗 / 退出搜索 / 返回列表 |

> 在输入框、下拉框或可编辑区域聚焦时，单键快捷键不会触发。另有全局快捷键 `Alt+Shift+R` 打开阅读器（可在 `chrome://extensions/shortcuts` 修改）。

## 🔐 数据与隐私

- **本地优先**：订阅、文章、分组、已读 / 收藏状态全部保存在浏览器本地，不上传到任何服务器。
- **网络请求范围**：仅在刷新订阅、探测订阅源、添加订阅、提取全文时，由扩展直接请求对应站点；不加载远程脚本、字体、统计或广告。
- **权限说明**：
  - `host_permissions: http://*/*, https://*/*`：RSS 阅读器需要从任意站点抓取订阅源与文章正文，无法预先枚举域名。
  - `storage` / `unlimitedStorage`：保存设置与本地文章库。
  - `alarms`：定时刷新。
  - `notifications`：新文章系统通知（可关闭）。
  - `contextMenus`：右键订阅当前页。
  - `activeTab`：popup 中「订阅当前页面」读取当前标签页地址。
- **内容安全**：第三方 HTML 在写入页面前统一经过 DOMPurify 净化；扩展页面启用 CSP，禁止内联脚本与远程脚本。
- **全文提取**：仅在你打开文章且需要全文时请求原文页面；关闭「自动提取全文」后只在点击按钮时请求。

## 🏗️ 技术架构

```
manifest.json              Manifest V3 配置
reader.html                阅读器页面（三栏）
popup.html                 工具栏弹窗
src/
  background.js            Service Worker：抓取、解析、定时刷新、通知、角标、OPML
  core/
    constants.js           常量、默认设置、推荐订阅、消息类型
    utils.js               URL / 时间 / 文本 / 哈希等纯函数
    db.js                  IndexedDB 数据层（feeds / articles / folders / meta）
    selectors.js           计数、筛选、排序、分组等纯函数
    settings.js            chrome.storage.local 设置封装
    messaging.js           页面 ↔ 后台消息与事件封装
    feed-parser.js         RSS 2.0 / Atom / RDF / JSON Feed 解析与发现
    opml.js                OPML 解析与生成
    sanitize.js            DOMPurify 白名单净化、链接与图片重写
    extract.js             Readability 正文提取
    fulltext.js            全文抓取与错误处理
  ui/
    tokens.css             设计变量与基础样式
    theme-init.js / theme.js  无闪烁主题初始化
    icons.js               内联 SVG 图标
    reader.js / reader.css 阅读器交互与样式
    popup.js / popup.css   弹窗交互与样式
vendor/                    打包后的 Readability / DOMPurify / fast-xml-parser / highlight.js
assets/                    图标、品牌标志与 Pixyll 字体（Merriweather / Lato）
tests/
  unit/                    Node 单元测试（解析、净化、数据库、选择器、工具）
  e2e/                     Playwright 端到端测试 + 本地 mock 媒体库
docs/                      架构契约与界面截图
scripts/                   依赖打包、图标生成、测试运行、扩展打包
```

**数据流**

1. `background.js` 通过 `fetch` 抓取订阅源，交给 `feed-parser.js` 解析；`buildArticles` 生成稳定文章 ID 并保留已读 / 收藏 / 全文缓存，写入 IndexedDB。
2. 后台通过 `chrome.runtime.sendMessage` 广播 `dataChanged` / `refreshState`；阅读器与 popup 监听后重新读取数据。
3. 页面通过 `chrome.runtime.sendMessage` 调用 `refreshAll`、`probeFeed`、`addFeed`、`importOpml` 等；后台统一返回 `{ ok, data | error }`。
4. 阅读时，订阅源正文与全文提取结果都先经过 `sanitizeArticleHtml` 净化，再插入阅读区。
5. 全文提取在页面侧通过 `fetchFullText` 完成（使用扩展的 host 权限），结果缓存回 IndexedDB。

**设计**

- 视觉：界面为纸感暖白（`#faf7f1` / `#fffdf8`）、森林绿（`#173a2e` / `#1f5c47`）、陶土橙（`#c96f43`）；阅读区排版参考 Typora 的 **Pixyll** 主题：Merriweather Light 正文、Lato Bold 标题、`#333` 墨色、`#463F5C` 链接、斜体灰边引用、灰字等宽代码与通栏细线表格。字体文件（`assets/fonts/`）随扩展离线打包，中文回退系统宋体 / 黑体。
- 布局：左侧订阅侧栏 256px、中间阅读区自适应、右侧文章列表 300px（窄屏收为抽屉 / 全屏阅读）；文章栏在 1440–2560px 视口下与窗口中心仅约 22px 偏移，阅读区版心最大 1010px（正文 780–906px）。
- 全部样式变量集中在 `src/ui/tokens.css`，深色主题通过 `data-theme="dark"` 切换。
- 不使用前端框架与运行时构建步骤：原生 ES Modules + 原生 CSS，扩展可直接加载；只有第三方库通过 esbuild 预打包到 `vendor/`。

## 🧪 开发与测试

```bash
# 安装依赖（仅开发/测试需要；加载扩展不需要）
npm install

# 重新打包第三方库（vendor/ 已提交，通常无需运行）
npm run vendor

# 单元测试（Node 内置 test runner；在当前进程内运行）
npm test

# 端到端测试（Playwright + 本地 mock RSS 服务）
# 需要本机有 Playwright Chromium；默认使用 %LOCALAPPDATA%\ms-playwright\chromium-1208
npm run test:e2e

# 重新生成界面截图
npm run screenshots

# 生成可分发 zip
npm run package
```

- **当前测试状态（2026-12-22，Chromium 145）**：单元测试 **10 个文件 / 75 项全部通过**；端到端测试 **14 个分组 / 52 项全部通过**，全程 0 条控制台错误、0 个未捕获异常、0 个本地资源失败。
- 单元测试覆盖：工具函数、选择器、IndexedDB 数据层、RSS 2.0 / Atom / RDF / JSON Feed 解析、OPML 往返、HTML 净化（XSS / 懒加载 / 相对链接 / 代码语言 class 白名单）、Readability 正文提取、全文抓取（超时 / 非 HTML / 超大响应 / 失败回退）、highlight.js 语法高亮与自动识别、后台消息链路（添加订阅、刷新、ETag 304、OPML 导入导出、角标与通知）。
- 端到端测试覆盖：首次安装欢迎页、添加订阅（直接地址 + 网站发现 + 候选 + 失败与重复）、阅读与自动标已读、`j/k` 键盘导航、收藏、搜索、筛选、排序、全部标为已读与撤销、快捷键、全文自动/手动提取与净化、刷新新增文章与 ETag 304、分组创建/重命名/删除、编辑/删除订阅、OPML 导出与导入、设置与持久化、主题/字号/图片开关、popup 全流程、代码块语法高亮与语言标签、三栏与窄屏布局、清空数据，以及控制台错误检查。
- 测试使用本地 mock 服务器，不依赖外网。测试运行需要启动 Chromium；在受限沙箱环境中需为 `npm run test:e2e` / `npm run screenshots` 授予 `danger-full-access`。
- 截图脚本见 `tests/e2e/screenshots.mjs`；测试与 mock 媒体库见 `tests/e2e/`，单元测试见 `tests/unit/`。

## ⚠️ 已知限制

- 仅支持 RSS 2.0 / Atom 1.0 / RDF (RSS 1.0) / JSON Feed；不解析需要登录、强反爬或完全由前端脚本渲染的站点（全文提取失败时会回退到订阅源内容）。
- 全文提取基于 Readability 启发式算法，部分站点可能提取不完整或包含多余元素；可随时切换回订阅源正文或打开原文。
- 某些订阅源会拦截非浏览器请求、要求特定 User-Agent 或已停止维护；刷新失败时错误会显示在订阅上，不影响其他订阅。
- 自动刷新依赖浏览器运行与 `chrome.alarms`；浏览器完全关闭期间不会抓取，下次启动后会按需补刷。
- 通知在操作系统层面可能被系统「勿扰模式」或浏览器通知设置拦截。
- 当前界面为中文；暂未提供多语言切换。
- 推荐订阅源为静态示例，可能因站点改版或网络环境而无法访问；不影响添加自己的订阅。

## 🗺️ 路线图

- 文章离线缓存 / 图片本地化与导出
- 自定义规则与按关键词过滤
- 阅读进度、标签与笔记
- 更多订阅源发现方式（Feedbin / Miniflux 等同步）
- 多语言界面

## 🙏 致谢

- [Mozilla Readability](https://github.com/mozilla/readability) — 正文提取
- [DOMPurify](https://github.com/cure53/DOMPurify) — HTML 安全净化
- [highlight.js](https://highlightjs.org/) — 代码块语法高亮
- [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) — XML / OPML 解析
- 图标与插图均为本项目自制 / 内联 SVG

第三方组件许可证详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
