/**
 * 拾光 RSS — E2E 主测试入口（`npm run test:e2e`）
 *
 * 完全本地：启动 mock RSS 服务 + 系统 Chromium 145 加载扩展根目录，按
 * docs/ARCHITECTURE.md 第 8 节逐项验证真实用户流程，并断言：
 *   - IndexedDB 数据（feed / article / folder / read / starred / fulltext 缓存）
 *   - chrome.storage 设置、主题持久化、action 角标、alarms 定时器
 *   - mock 服务端请求日志（ETag / If-None-Match → 304、全文页抓取、新增文章）
 *   - 页面布局（三栏宽度、非重叠、正文版心、窄屏返回列表）
 *   - 全流程零 console.error / 零未捕获异常 / 零本地资源失败
 *
 * 运行需要能 spawn Chromium（danger-full-access）；受限沙箱会报 spawn EPERM。
 * 可选环境变量：SG_E2E_HEADFUL=1（有头模式调试）、SG_E2E_KEEP_PROFILE=1（保留临时 profile）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockServer } from './mock-server.mjs';
import { FULLTEXT_MARKERS, SEARCH_KEYWORD } from './mock-content.mjs';
import { READ_LATER_FEED_ID, UNCATEGORIZED_ID } from '../../src/core/constants.js';
import {
  ROOT,
  SCREENSHOT_DIR,
  attachErrorCollector,
  closeContext,
  getAlarm,
  getBadge,
  launchExtension,
  openPopup,
  openReader,
  readDb,
  readSettings,
  readTheme,
  sleep,
  summarizeErrors,
  waitFor,
  waitForDb,
  waitForExtensionReaderPage,
  waitForReader,
  waitForToast,
} from './harness.mjs';

/* ────────────────────────── 断言与测试框架 ────────────────────────── */

const runStartedAt = Date.now();
const results = [];
let currentGroup = '';

function group(name) {
  currentGroup = name;
  console.log(`\n── ${name} ──────────────────────────────────────────`);
}

async function test(name, fn, { timeout = 60000 } = {}) {
  const started = Date.now();
  let timer = null;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`测试超时（${timeout}ms）`)), timeout);
      }),
    ]);
    const duration = Date.now() - started;
    results.push({ group: currentGroup, name, ok: true, duration });
    console.log(`  PASS  ${name}  (${duration}ms)`);
  } catch (error) {
    const duration = Date.now() - started;
    results.push({ group: currentGroup, name, ok: false, duration, error });
    console.log(`  FAIL  ${name}  (${duration}ms)`);
    const lines = String(error?.stack || error?.message || error).split('\n');
    for (const line of lines.slice(0, 8)) console.log(`        ${line}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

function assertIncludes(haystack, needle, label) {
  if (!String(haystack).includes(needle)) {
    throw new Error(`${label}：期望包含 ${JSON.stringify(needle)}，实际 ${JSON.stringify(String(haystack).slice(0, 240))}`);
  }
}

function assertMatch(value, regex, label) {
  if (!regex.test(String(value))) {
    throw new Error(`${label}：${JSON.stringify(String(value).slice(0, 240))} 不匹配 ${regex}`);
  }
}

function near(actual, expected, tolerance, label) {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${label}：期望 ${expected} ± ${tolerance}，实际 ${actual}`);
  }
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ────────────────────────── 页面操作助手 ────────────────────────── */

const tid = (id) => `[data-testid="${id}"]`;

function L(page, id) {
  return page.locator(tid(id));
}

async function visible(page, id, { timeout = 12000 } = {}) {
  try {
    await L(page, id).first().waitFor({ state: 'visible', timeout });
  } catch {
    throw new Error(`元素 [data-testid="${id}"] 在 ${timeout}ms 内不可见`);
  }
}

async function hidden(page, id, { timeout = 12000 } = {}) {
  try {
    await L(page, id).first().waitFor({ state: 'hidden', timeout });
  } catch {
    throw new Error(`元素 [data-testid="${id}"] 在 ${timeout}ms 内仍可见（应隐藏）`);
  }
}

async function click(page, id, { timeout = 12000 } = {}) {
  const loc = L(page, id).first();
  await loc.waitFor({ state: 'visible', timeout });
  await loc.click({ timeout });
  return loc;
}

async function clickIn(row, id, { timeout = 10000 } = {}) {
  const loc = row.locator(tid(id)).first();
  await loc.waitFor({ state: 'visible', timeout });
  await loc.click({ timeout });
  return loc;
}

async function textOf(page, id) {
  return (await L(page, id).first().innerText()).trim();
}

async function listCount(page) {
  return L(page, 'article-item').count();
}

async function waitForListCount(page, expected, { timeout = 12000, label } = {}) {
  await waitFor(async () => (await listCount(page)) === expected, {
    timeout,
    label: label || `文章列表数量 === ${expected}`,
  });
}

async function waitForListTitle(page, part, { timeout = 10000 } = {}) {
  await waitFor(
    async () => {
      const text = await L(page, 'list-title').first().innerText().catch(() => '');
      return text.includes(part);
    },
    { timeout, label: `列表标题包含「${part}」` }
  );
}

async function navCount(page, id) {
  const text = await L(page, id).first().innerText();
  const match = text.match(/(\d+)/);
  return match ? Number(match[1]) : 0;
}

async function waitForNav(page, id, expected, { timeout = 10000 } = {}) {
  await waitFor(async () => (await navCount(page, id)) === expected, {
    timeout,
    label: `${id} 计数 === ${expected}`,
  });
}

async function waitForBadge(context, expected, { timeout = 10000 } = {}) {
  await waitFor(
    async () => {
      const badge = await getBadge(context, { timeout: 3000 });
      return badge.text === expected;
    },
    { timeout, interval: 150, label: `action 角标 === ${JSON.stringify(expected)}` }
  );
}

function summarizeDb(db) {
  const unread = db.articles.filter((a) => !a.read).length;
  const read = db.articles.filter((a) => a.read).length;
  const starred = db.articles.filter((a) => a.starred).length;
  return { feeds: db.feeds.length, articles: db.articles.length, folders: db.folders.length, unread, read, starred };
}

async function waitForCounts(page, expected, { timeout = 12000, label } = {}) {
  return waitForDb(
    page,
    (db) => {
      const summary = summarizeDb(db);
      return Object.entries(expected).every(([key, value]) => summary[key] === value);
    },
    { timeout, label: label || `IndexedDB 计数 ${JSON.stringify(expected)}` }
  );
}

function articleByTitle(db, part) {
  return db.articles.find((article) => String(article.title || '').includes(part));
}

function feedByUrl(db, url) {
  return db.feeds.find((feed) => feed.url === url);
}

function feedByTitle(db, part) {
  return db.feeds.find((feed) => String(feed.title || '').includes(part));
}

async function waitForSetting(page, key, expected, { timeout = 8000 } = {}) {
  await waitFor(
    async () => {
      const settings = await readSettings(page);
      return Boolean(settings) && settings[key] === expected;
    },
    { timeout, label: `settings.${key} === ${JSON.stringify(expected)}` }
  );
}

async function waitForTheme(page, expected, { timeout = 8000 } = {}) {
  await waitFor(
    async () => {
      const state = await readTheme(page);
      return Object.entries(expected).every(([key, value]) => state[key] === value);
    },
    { timeout, label: `主题状态 ${JSON.stringify(expected)}` }
  );
}

async function ensureNavAll(page) {
  await click(page, 'nav-all');
  await waitForListTitle(page, '全部');
  await sleep(100);
}

async function selectArticle(page, titlePart, { ensureAll = true } = {}) {
  if (ensureAll) await ensureNavAll(page);
  const item = L(page, 'article-item').filter({ hasText: titlePart }).first();
  await item.waitFor({ state: 'visible', timeout: 12000 });
  await item.click();
  await waitFor(
    async () => {
      const title = await L(page, 'article-title').first().innerText().catch(() => '');
      return title.includes(titlePart);
    },
    { timeout: 12000, label: `阅读区显示《${titlePart}》` }
  );
  await sleep(150);
}

async function openAddModal(page, via = 'add-feed-btn') {
  if (await L(page, 'add-feed-modal').isVisible()) return;
  await click(page, via);
  await visible(page, 'add-feed-modal');
  await sleep(120);
}

async function probeUrl(page, url) {
  const input = L(page, 'feed-url-input').first();
  await input.fill(url);
  await click(page, 'probe-feed-btn');
  return waitFor(
    async () => {
      if (await L(page, 'feed-preview').isVisible()) return 'preview';
      if (await L(page, 'feed-candidates').isVisible()) return 'candidates';
      if (await L(page, 'add-feed-error').isVisible()) return 'error';
      return null;
    },
    { timeout: 15000, label: `探测 ${url} 的结果` }
  );
}

/**
 * 通过添加弹窗订阅一个源。
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} opts.title 预览/订阅后应出现的标题
 * @param {string} [opts.via] 打开弹窗的按钮 testid
 * @param {string} [opts.candidate] 候选列表里要点击的候选文案（多候选页面）
 * @param {string} [opts.folder] 分组 label
 * @param {number} [opts.articleCount] 添加后列表应显示的文章数
 */
async function addFeed(page, { url, title, via = 'add-feed-btn', candidate, folder, articleCount }) {
  await openAddModal(page, via);
  const outcome = await probeUrl(page, url);
  if (outcome === 'error') {
    throw new Error(`探测 ${url} 失败：${await textOf(page, 'add-feed-error')}`);
  }
  if (outcome === 'candidates') {
    assert(candidate, `探测 ${url} 返回候选列表，但未指定要点击的候选`);
    const item = L(page, 'candidate-item').filter({ hasText: candidate }).first();
    await item.waitFor({ state: 'visible', timeout: 8000 });
    await item.click();
    await visible(page, 'feed-preview', { timeout: 15000 });
  }
  await visible(page, 'feed-preview');
  await waitFor(
    async () => (await L(page, 'feed-preview').first().innerText()).includes(title),
    { timeout: 8000, label: `预览包含「${title}」` }
  );
  if (folder) await L(page, 'feed-folder-select').first().selectOption({ label: folder });
  await click(page, 'confirm-add-feed');
  await hidden(page, 'add-feed-modal', { timeout: 15000 });
  await waitForToast(page, new RegExp(`已订阅.*${escapeRegExp(title)}`));
  await waitForListTitle(page, title);
  if (articleCount != null) await waitForListCount(page, articleCount);
}

async function openManage(page) {
  if (await L(page, 'manage-feeds-modal').isVisible()) return;
  await click(page, 'manage-feeds-btn');
  await visible(page, 'manage-feeds-modal');
  await sleep(150);
}

async function closeManage(page) {
  if (await L(page, 'manage-feeds-modal').isVisible()) {
    await click(page, 'manage-modal-close');
    await hidden(page, 'manage-feeds-modal');
  }
}

async function openSettings(page) {
  if (await L(page, 'settings-modal').isVisible()) return;
  await click(page, 'settings-btn');
  await visible(page, 'settings-modal');
  await sleep(150);
}

async function closeSettings(page) {
  if (await L(page, 'settings-modal').isVisible()) {
    await click(page, 'settings-close');
    await hidden(page, 'settings-modal');
  }
}

async function setCheckbox(page, id, checked) {
  const box = L(page, id).first();
  await box.waitFor({ state: 'attached', timeout: 8000 });
  if ((await box.isChecked()) !== checked) await box.setChecked(checked, { timeout: 8000 });
}

async function createFolder(page, name) {
  await click(page, 'new-folder-btn');
  await visible(page, 'add-folder-modal');
  await L(page, 'add-folder-name').first().fill(name);
  await click(page, 'add-folder-save');
  await hidden(page, 'add-folder-modal');
  await waitForDb(page, (db) => db.folders.some((f) => f.name === name), { label: `分组「${name}」写入 IndexedDB` });
  await waitFor(
    async () => (await L(page, 'folder-item').filter({ hasText: name }).count()) >= 1,
    { timeout: 8000, label: `侧栏出现分组「${name}」` }
  );
  await sleep(120);
}

async function getFolderRow(page, name) {
  return L(page, 'folder-item').filter({ hasText: name }).first();
}

async function openRowMenu(page, row) {
  await row.scrollIntoViewIfNeeded().catch(() => {});
  await row.hover();
  await sleep(120);
  const btn = row.locator('[data-testid="folder-menu-btn"], [data-testid="feed-menu-btn"]').first();
  await btn.waitFor({ state: 'visible', timeout: 6000 });
  await btn.click();
  await sleep(150);
}

async function waitForImagesLoaded(page, selector = `${tid('article-content')} img`) {
  const images = page.locator(selector);
  const count = await images.count();
  for (let i = 0; i < count; i += 1) {
    await images.nth(i).scrollIntoViewIfNeeded().catch(() => {});
  }
  await waitFor(
    async () =>
      page.evaluate((sel) => {
        const list = [...document.querySelectorAll(sel)];
        return list.length > 0 && list.every((img) => img.complete && img.naturalWidth > 0);
      }, selector),
    { timeout: 12000, label: '文章图片全部加载完成' }
  );
  await page.evaluate(() => {
    const scroller = document.getElementById('reader-scroll');
    if (scroller) scroller.scrollTop = 0;
  });
  await sleep(150);
}

async function getArticleFontPx(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="article-content"]');
    if (!root) return 0;
    const el = root.querySelector('p') || root;
    return parseFloat(getComputedStyle(el).fontSize) || 0;
  });
}

async function waitForFontPx(page, expected, { timeout = 8000 } = {}) {
  await waitFor(
    async () => {
      const px = await getArticleFontPx(page);
      return Math.abs(px - expected) <= 0.6;
    },
    { timeout, label: `正文计算字号 === ${expected}px` }
  );
}

async function sidebarOpen(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="sidebar"]');
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return rect.width > 10 && rect.right > 1 && rect.x >= -1 && cs.visibility !== 'hidden' && cs.display !== 'none';
  });
}

async function waitSidebar(page, expected, { timeout = 6000 } = {}) {
  await waitFor(async () => (await sidebarOpen(page)) === expected, {
    timeout,
    label: `侧栏${expected ? '打开' : '收起'}`,
  });
}

/* ────────────────────────── 主流程 ────────────────────────── */

const HEADFUL = process.env.SG_E2E_HEADFUL === '1';
const KEEP_PROFILE = process.env.SG_E2E_KEEP_PROFILE === '1';

const PREFLIGHT = [
  'manifest.json',
  'reader.html',
  'popup.html',
  'src/background.js',
  'src/ui/reader.js',
  'src/ui/reader.css',
  'src/ui/popup.js',
  'src/ui/popup.css',
  'src/core/feed-parser.js',
  'src/core/opml.js',
  'src/core/sanitize.js',
  'src/core/extract.js',
  'src/core/fulltext.js',
];

const server = await startMockServer();
let session = null;
let popupSession = null;
const collectors = [];
let exitCode = 0;

function trackPage(page, label) {
  if (collectors.some((c) => c.page === page)) return collectors.find((c) => c.page === page);
  const entry = attachErrorCollector(page, label);
  collectors.push(entry);
  return entry;
}

function watchContext(context, prefix) {
  context.on('page', (page) => {
    if (!collectors.some((c) => c.page === page)) {
      trackPage(page, `${prefix}:auto:${page.url() || 'new'}`);
    }
  });
  for (const page of context.pages()) trackPage(page, `${prefix}:initial`);
}

async function main() {
  console.log('拾光 RSS · E2E');
  console.log(`workspace: ${ROOT}`);
  console.log(`mock server: ${server.url}`);
  console.log(`chromium: ${process.env.SG_CHROME_PATH || '%LOCALAPPDATA%\\ms-playwright\\chromium-1208\\chrome-win64\\chrome.exe'}`);
  console.log(`mode: ${HEADFUL ? 'headful' : 'headless'}`);

  const missing = PREFLIGHT.filter((file) => !fs.existsSync(path.join(ROOT, file)));
  if (missing.length) {
    console.error(`\n[预检失败] 以下应用文件尚未就绪：\n  - ${missing.join('\n  - ')}`);
    exitCode = 1;
    return;
  }

  /* ───────────── 启动扩展 ───────────── */
  session = await launchExtension({ headless: !HEADFUL });
  const { context, extensionId } = session;
  watchContext(context, 'main');
  console.log(`extension id: ${extensionId}`);

  /* ═════════════ 1. 首次安装与欢迎页 ═════════════ */
  group('1. 首次安装与欢迎页');

  let page = await waitForExtensionReaderPage(context, { timeout: 12000 });
  if (page) trackPage(page, 'main:welcome');
  else page = await openReader(context, extensionId);

  await test('首次安装自动打开 reader.html?welcome=1', async () => {
    assert(page.url().includes('/reader.html'), `自动打开的页面应为 reader.html，实际 ${page.url()}`);
    assertIncludes(page.url(), 'welcome=1', '欢迎页 URL 参数');
    await waitForReader(page);
  });

  await test('空状态：onboarding 欢迎 hero、推荐订阅与空列表', async () => {
    await waitForReader(page);
    await visible(page, 'reader-app');
    await visible(page, 'onboarding');
    await visible(page, 'onboarding-add-btn');
    await visible(page, 'onboarding-import-btn');
    const onboardingText = await textOf(page, 'onboarding');
    assertIncludes(onboardingText, '安静的角落', 'onboarding 标题');
    const suggestions = L(page, 'suggestion-item');
    assert((await suggestions.count()) >= 3, `onboarding 推荐订阅应 >= 3 个，实际 ${await suggestions.count()}`);
    assert((await suggestions.first().getAttribute('data-suggestion-id')) !== null, 'suggestion-item 缺少 data-suggestion-id');
    await visible(page, 'list-empty');
    assertIncludes(await textOf(page, 'list-empty'), '添加', '空列表引导应引导添加订阅');
    assertEqual(await navCount(page, 'nav-all'), 0, 'nav-all 计数');
    assertEqual(await navCount(page, 'nav-unread'), 0, 'nav-unread 计数');
    const db = await readDb(page);
    assertEqual(db.feeds.length, 0, '初始 feeds 数');
    assertEqual(db.articles.length, 0, '初始 articles 数');
    await waitForBadge(context, '');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 1, `1440 宽下页面横向溢出 ${overflow}px`);
  });

  /* ═════════════ 2. 添加订阅 ═════════════ */
  group('2. 添加订阅（网站自动发现 / 多候选 / 直连 RSS·Atom·RDF·JSON / 失败与重复）');

  await test('网站首页自动发现（单候选直接预览）并订阅「拾光周刊」', async () => {
    await openAddModal(page, 'onboarding-add-btn');
    await visible(page, 'feed-url-input');
    const outcome = await probeUrl(page, `${server.url}/`);
    assertEqual(outcome, 'preview', '单候选首页探测结果（应直接出现预览）');
    assert(!(await L(page, 'feed-candidates').isVisible()), '单候选首页不应出现候选列表');
    const preview = await textOf(page, 'feed-preview');
    assertIncludes(preview, '拾光周刊', '预览标题');
    assertIncludes(preview, '在信息洪流里', '预览描述');
    assertIncludes(preview, '慢读', '预览最近文章');
    await click(page, 'confirm-add-feed');
    await hidden(page, 'add-feed-modal');
    await waitForToast(page, /已订阅.*拾光周刊/);
    await waitForListTitle(page, '拾光周刊');
    await waitForListCount(page, 6);
    await waitForDb(page, (db) => {
      const feed = db.feeds.find((f) => f.url === server.feedUrl('weekly'));
      return Boolean(feed) && db.articles.filter((a) => a.feedId === feed.id).length === 6;
    }, { label: '拾光周刊订阅及 6 篇文章入库' });
    const db = await readDb(page);
    const feed = feedByUrl(db, server.feedUrl('weekly'));
    assertEqual(feed.title, '拾光周刊', 'feed.title');
    assertEqual(feed.itemCount, 6, 'feed.itemCount');
    assertEqual(await navCount(page, 'nav-unread'), 6, 'nav-unread');
    await waitForBadge(context, '6');
  });

  await test('探测失败（404 / 非订阅源）在弹窗内报错且不关闭，可修改后重试', async () => {
    await openAddModal(page, 'add-feed-btn');
    const first = await probeUrl(page, `${server.url}/feeds/missing.xml`);
    assertEqual(first, 'error', '404 订阅源探测结果');
    const error1 = await textOf(page, 'add-feed-error');
    assert(error1.length > 0, '404 错误提示不应为空');
    await visible(page, 'add-feed-modal');
    await visible(page, 'add-feed-error');

    const second = await probeUrl(page, `${server.url}/feeds/broken.xml`);
    assertEqual(second, 'error', '非订阅源内容探测结果');
    await waitFor(
      async () => {
        const text = await textOf(page, 'add-feed-error');
        return text.length > 0 && text !== error1;
      },
      { timeout: 8000, label: '错误提示随新地址更新' }
    );
    const error2 = await textOf(page, 'add-feed-error');
    assertMatch(error2, /不是有效|订阅源|RSS|Atom|解析|格式|识别/, '非订阅源错误提示');
    await visible(page, 'add-feed-modal');

    // 改成有效地址后应恢复：关闭弹窗，后续测试再走正常流程
    await click(page, 'add-feed-close');
    await hidden(page, 'add-feed-modal');
  });

  await test('多候选页面 /discover/：展示 2 个候选，选择「设计札记」后预览并订阅（Atom）', async () => {
    await openAddModal(page, 'add-feed-btn');
    const outcome = await probeUrl(page, `${server.url}/discover/`);
    assertEqual(outcome, 'candidates', '多候选页面探测结果');
    await visible(page, 'feed-candidates');
    const candidates = L(page, 'candidate-item');
    await waitFor(async () => (await candidates.count()) === 2, { label: '候选数量 === 2' });
    const candidateTexts = await candidates.allInnerTexts();
    assert(candidateTexts.some((t) => t.includes('设计札记')), `候选应包含设计札记，实际：${candidateTexts.join(' | ')}`);
    assert(candidateTexts.some((t) => t.includes('阅读室')), `候选应包含阅读室，实际：${candidateTexts.join(' | ')}`);
    assert(!(await L(page, 'feed-preview').isVisible()), '选择候选前不应出现预览');

    await candidates.filter({ hasText: '设计札记' }).first().click();
    await visible(page, 'feed-preview', { timeout: 15000 });
    await waitFor(async () => (await textOf(page, 'feed-preview')).includes('设计札记'), { label: '预览显示设计札记' });
    assertIncludes(await textOf(page, 'feed-preview'), 'Design Notes', 'Atom 预览描述');
    await click(page, 'confirm-add-feed');
    await hidden(page, 'add-feed-modal');
    await waitForToast(page, /已订阅.*设计札记/);
    await waitForListTitle(page, '设计札记');
    await waitForListCount(page, 5);
    await waitForDb(page, (db) => {
      const feed = db.feeds.find((f) => f.url === server.feedUrl('design'));
      return Boolean(feed) && db.articles.filter((a) => a.feedId === feed.id).length === 5;
    }, { label: '设计札记（Atom）入库' });
    const db = await readDb(page);
    const atomArticle = articleByTitle(db, 'The Quiet Interface');
    assert(atomArticle, '应解析出 Atom 文章《The Quiet Interface》');
    assertEqual(atomArticle.author, '陈默', 'Atom 作者');
    assert(atomArticle.link.startsWith(`${server.url}/articles/`), `Atom 文章链接应为绝对地址：${atomArticle.link}`);
    assert(atomArticle.image.startsWith(`${server.url}/media/`), `Atom 文章图片应为绝对地址：${atomArticle.image}`);
  });

  await test('直接订阅 RSS（拾光实验室）、RDF（阅读室）、JSON Feed（晨间来信）', async () => {
    await addFeed(page, { url: server.feedUrl('dynamic'), title: '拾光实验室', articleCount: 3 });
    await addFeed(page, { url: server.feedUrl('notes'), title: '阅读室', articleCount: 4 });
    await addFeed(page, { url: server.feedUrl('letters'), title: '晨间来信', articleCount: 4 });

    await waitForDb(page, (db) => db.feeds.length === 5 && db.articles.length === 22, {
      label: '5 个订阅源、22 篇文章入库',
    });
    const db = await readDb(page);
    assertEqual(db.feeds.length, 5, 'feeds 总数');

    // RDF
    const rdfArticle = articleByTitle(db, '注意力的艺术');
    assert(rdfArticle, '应解析出 RDF 文章《注意力的艺术》');
    assertEqual(rdfArticle.author, '沈知', 'RDF 作者');
    assert(rdfArticle.categories.includes('阅读'), 'RDF 分类应包含「阅读」');
    assert(rdfArticle.image.startsWith(`${server.url}/media/`), `RDF 文章图片应为绝对地址：${rdfArticle.image}`);

    // JSON Feed
    const jsonArticle = articleByTitle(db, '第一封：慢一点的早晨');
    assert(jsonArticle, '应解析出 JSON Feed 文章《第一封：慢一点的早晨》');
    assertEqual(jsonArticle.author, '苏木', 'JSON Feed 作者');
    assert(jsonArticle.image.startsWith(`${server.url}/media/`), 'JSON Feed image 应为绝对地址');

    // JSON Feed 内容里的相对图片地址（letter-02）保留在 contentHtml 中，渲染时由 sanitize 按文章链接重写；
    // 这里先确认订阅源内容确实带相对地址，渲染后的绝对地址在场景 3 验证。
    const relativeImgArticle = articleByTitle(db, '第二封：微小之物的清单');
    assert(relativeImgArticle, '应解析出《第二封：微小之物的清单》');
    assertIncludes(
      relativeImgArticle.contentHtml,
      'src="/media/inline-cup.svg"',
      'JSON Feed 内容中的相对图片地址应保留为相对地址（供渲染时按 baseUrl 重写）'
    );

    // 全部 22 篇的 link / image 都是绝对 http 地址
    for (const article of db.articles) {
      assert(article.link.startsWith(`${server.url}/articles/`), `文章链接应为绝对地址：${article.title} → ${article.link}`);
      assert(article.image.startsWith(`${server.url}/media/`), `文章封面应为绝对地址：${article.title} → ${article.image}`);
      assert(Number.isFinite(article.publishedAt) && article.publishedAt > 0, `publishedAt 应为毫秒时间戳：${article.title}`);
      assert(article.read === 0 && article.starred === 0, `新文章应未读未收藏：${article.title}`);
      assert(String(article.contentText || '').length > 0, `contentText 不应为空：${article.title}`);
    }

    // 侧栏 / 列表 / 角标
    await ensureNavAll(page);
    await waitForListCount(page, 22);
    await waitFor(async () => (await L(page, 'feed-item').count()) === 5, { label: '侧栏 5 个订阅行' });
    await waitForNav(page, 'nav-all', 22);
    await waitForNav(page, 'nav-unread', 22);
    await waitForNav(page, 'nav-starred', 0);
    await waitForNav(page, 'nav-read', 0);
    await waitForBadge(context, '22');

    // 列表排序：最新在前，首篇为 12-21 11:30 的《慢读》
    const firstText = await L(page, 'article-item').first().innerText();
    assertIncludes(firstText, '慢读：把注意力还给自己', '最新排序首篇');
  });

  await test('重复订阅同一订阅源：提示「已经订阅过这个源」，不产生重复数据', async () => {
    await openAddModal(page, 'add-feed-btn');
    const outcome = await probeUrl(page, server.feedUrl('weekly'));
    assertEqual(outcome, 'preview', '已订阅源探测结果');
    await click(page, 'confirm-add-feed');
    await waitForToast(page, /已经订阅过这个源/);
    await hidden(page, 'add-feed-modal', { timeout: 8000 });
    await waitForListTitle(page, '拾光周刊');
    const db = await readDb(page);
    assertEqual(db.feeds.length, 5, '重复订阅后 feeds 数不变');
    assertEqual(db.articles.length, 22, '重复订阅后 articles 数不变');
    await ensureNavAll(page);
    await waitForListCount(page, 22);
  });

  /* ═════════════ 3. 阅读、已读与角标 ═════════════ */
  group('3. 阅读文章、自动标记已读、键盘 j/k、打开原文与角标');

  await test('点击文章阅读：内容/订阅名/日期/阅读时长正确渲染', async () => {
    await ensureNavAll(page);
    const first = L(page, 'article-item').first();
    const firstId = await first.getAttribute('data-article-id');
    assert(firstId, 'article-item 缺少 data-article-id');
    await first.click();
    await waitFor(async () => (await textOf(page, 'article-title')).includes('慢读：把注意力还给自己'), {
      label: '阅读区显示《慢读》',
    });
    await visible(page, 'article-content');
    const content = await textOf(page, 'article-content');
    assertIncludes(content, '慢读', '正文内容');
    assertIncludes(content, '一、先把手机放到另一个房间', '正文小标题');
    assertIncludes(content, '把手机放到客厅充电', '正文段落');
    assert((await L(page, 'article-content').locator('p').count()) >= 4, '正文应渲染多个段落');
    assertIncludes(await textOf(page, 'article-feed'), '拾光周刊', 'article-feed');
    assert((await textOf(page, 'article-date')).length > 0, 'article-date 不应为空');
    assertMatch(await textOf(page, 'article-reading-time'), /\d+\s*分钟/, 'article-reading-time');
    // 阅读区工具栏按钮可见
    for (const id of ['star-btn', 'read-toggle-btn', 'fulltext-btn', 'open-original', 'font-decrease', 'font-increase', 'theme-toggle']) {
      await visible(page, id);
    }
    // 选中项高亮：data-article-id 对应项带选中态（aria-current / is-selected / aria-pressed 之一）
    const selected = await page.evaluate((id) => {
      const el = document.querySelector(`[data-testid="article-item"][data-article-id="${id}"]`);
      if (!el) return { found: false };
      return {
        found: true,
        ariaCurrent: el.getAttribute('aria-current'),
        classes: el.className,
        ariaSelected: el.getAttribute('aria-selected'),
      };
    }, firstId);
    assert(selected.found, '应能定位到被点击的 article-item');
    assert(
      selected.ariaCurrent || selected.ariaSelected === 'true' || /selected|active|current/i.test(selected.classes),
      `当前选中文章应有高亮态（aria-current / aria-selected / selected 类），实际：${JSON.stringify(selected)}`
    );
  });

  await test('打开文章自动标记已读：DB read/readAt、未读数与角标同步', async () => {
    await waitForDb(
      page,
      (db) => {
        const article = articleByTitle(db, '慢读：把注意力还给自己');
        return Boolean(article) && article.read === 1 && Number(article.readAt) > 0;
      },
      { label: '《慢读》read=1 且 readAt>0' }
    );
    await waitForCounts(page, { unread: 21, read: 1 }, { label: '未读 21 / 已读 1' });
    await waitForNav(page, 'nav-unread', 21);
    await waitForBadge(context, '21');
    await waitFor(async () => (await textOf(page, 'read-toggle-btn')).includes('标为未读'), {
      label: '已读文章的切换按钮显示「标为未读」',
    });
  });

  await test('键盘 j / k：下一篇 / 上一篇（到达边界不循环、不误触输入框）', async () => {
    await page.keyboard.press('j');
    await waitFor(async () => (await textOf(page, 'article-title')).includes('The Quiet Interface'), {
      label: 'j 选中下一篇《The Quiet Interface》',
    });
    await waitForDb(page, (db) => {
      const article = articleByTitle(db, 'The Quiet Interface');
      return Boolean(article) && article.read === 1;
    }, { label: 'j 选中的文章自动标记已读' });
    await waitForCounts(page, { unread: 20, read: 2 });
    await waitForNav(page, 'nav-unread', 20);
    await waitForBadge(context, '20');

    await page.keyboard.press('k');
    await waitFor(async () => (await textOf(page, 'article-title')).includes('慢读：把注意力还给自己'), {
      label: 'k 回到上一篇《慢读》',
    });
    await waitForCounts(page, { unread: 20, read: 2 }, { label: 'k 不改变已读状态' });
  });

  await test('订阅源内容中的相对图片在渲染时按文章链接重写为绝对地址（JSON Feed letter-02）', async () => {
    await selectArticle(page, '第二封：微小之物的清单');
    await waitFor(async () => {
      const imgs = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="article-content"] img')].map((img) => ({
          src: img.getAttribute('src'),
          dataSrc: img.getAttribute('data-src'),
        }))
      );
      return imgs.length >= 1 && imgs.every((img) => img.src && img.src.startsWith(`${server.url}/media/`) && img.dataSrc === null);
    }, { timeout: 10000, label: '相对图片重写为绝对地址' });
    const srcs = await page.evaluate(() => [...document.querySelectorAll('[data-testid="article-content"] img')].map((img) => img.getAttribute('src')));
    assert(srcs.includes(`${server.url}/media/inline-cup.svg`), `应渲染绝对图片地址 ${server.url}/media/inline-cup.svg，实际：${JSON.stringify(srcs)}`);

    // 还原阅读状态：打开即已读，这里重新标为未读，保持后续用例的计数前提
    await click(page, 'read-toggle-btn');
    await waitForDb(page, (db) => {
      const article = articleByTitle(db, '第二封：微小之物的清单');
      return Boolean(article) && article.read === 0;
    }, { label: '还原《第二封》为未读' });
    await waitForCounts(page, { unread: 20, read: 2 }, { label: '还原后未读 20 / 已读 2' });
    await waitForNav(page, 'nav-unread', 20);
    await waitForBadge(context, '20');
    await selectArticle(page, '慢读：把注意力还给自己');
  });

  await test('打开原文：在新标签打开 mock 文章页（http 链接）', async () => {
    const [original] = await Promise.all([
      context.waitForEvent('page', { timeout: 12000 }),
      click(page, 'open-original'),
    ]);
    await original.waitForURL(`${server.url}/articles/slow-reading-in-a-fast-world`, { timeout: 12000 });
    const title = await original.title();
    assertIncludes(title, '慢读：把注意力还给自己', '原文页标题');
    await original.close();
    await page.bringToFront();
  });

  /* ═════════════ 4. 收藏 / 未读 / 搜索 / 筛选 / 全部已读 / 快捷键 ═════════════ */
  group('4. 收藏、标记未读、搜索、筛选、排序、全部标为已读（撤销）与快捷键');

  await test('收藏：star-btn 切换 aria-pressed、DB starred 与「收藏」视图', async () => {
    await selectArticle(page, '慢读：把注意力还给自己');
    await waitFor(async () => (await L(page, 'star-btn').first().getAttribute('aria-pressed')) === 'false', {
      label: '初始 aria-pressed=false',
    });
    await click(page, 'star-btn');
    await waitForDb(page, (db) => {
      const article = articleByTitle(db, '慢读');
      return Boolean(article) && article.starred === 1;
    }, { label: '《慢读》starred=1' });
    await waitFor(async () => (await L(page, 'star-btn').first().getAttribute('aria-pressed')) === 'true', {
      label: 'aria-pressed=true',
    });
    await waitForNav(page, 'nav-starred', 1);

    await click(page, 'nav-starred');
    await waitForListTitle(page, '收藏');
    await waitForListCount(page, 1);
    assertIncludes(await L(page, 'article-item').first().innerText(), '慢读：把注意力还给自己', '收藏视图文章');
    await waitFor(async () => (await textOf(page, 'article-title')).includes('慢读'), { label: '阅读区仍显示《慢读》' });

    // 在收藏视图取消收藏 → 列表变空并展示收藏空状态
    await click(page, 'star-btn');
    await waitForDb(page, (db) => {
      const article = articleByTitle(db, '慢读');
      return Boolean(article) && article.starred === 0;
    }, { label: '取消收藏 starred=0' });
    await waitForNav(page, 'nav-starred', 0);
    await waitFor(async () => (await listCount(page)) === 0, { label: '收藏视图列表清空' });
    await visible(page, 'list-empty');
    assertIncludes(await textOf(page, 'list-empty'), '收藏', '收藏空状态文案');
    await ensureNavAll(page);
    await waitForListCount(page, 22);
  });

  await test('标记未读 / 标为已读：read-toggle-btn、未读数与角标同步', async () => {
    await selectArticle(page, '慢读：把注意力还给自己');
    await waitFor(async () => (await textOf(page, 'read-toggle-btn')).includes('标为未读'), {
      label: '已读文章按钮显示「标为未读」',
    });
    await click(page, 'read-toggle-btn');
    await waitForDb(page, (db) => {
      const article = articleByTitle(db, '慢读');
      return Boolean(article) && article.read === 0 && Number(article.readAt) === 0;
    }, { label: '《慢读》标记未读 read=0, readAt=0' });
    await waitForCounts(page, { unread: 21, read: 1 });
    await waitForNav(page, 'nav-unread', 21);
    await waitForBadge(context, '21');
    await waitFor(async () => (await textOf(page, 'read-toggle-btn')).includes('标为已读'), {
      label: '未读文章按钮显示「标为已读」',
    });

    await click(page, 'read-toggle-btn');
    await waitForDb(page, (db) => {
      const article = articleByTitle(db, '慢读');
      return Boolean(article) && article.read === 1 && Number(article.readAt) > 0;
    }, { label: '《慢读》重新标为已读' });
    await waitForCounts(page, { unread: 20, read: 2 });
    await waitForNav(page, 'nav-unread', 20);
    await waitForBadge(context, '20');
  });

  await test('搜索：关键词过滤、作者搜索、无结果空状态与清除', async () => {
    await ensureNavAll(page);
    await waitForListCount(page, 22);
    const search = L(page, 'search-input').first();
    await search.fill(SEARCH_KEYWORD);
    await waitFor(async () => (await listCount(page)) === 1, { timeout: 6000, label: `搜索 ${SEARCH_KEYWORD} 命中 1 篇` });
    assertIncludes(await L(page, 'article-item').first().innerText(), '为思考而生的工具', '搜索命中文章');
    await visible(page, 'search-clear');

    await click(page, 'search-clear');
    await waitForListCount(page, 22);
    assertEqual(await search.inputValue(), '', '清除搜索后输入框');

    await search.fill('zzzz-没有这个关键词');
    await waitFor(async () => (await listCount(page)) === 0, { timeout: 6000, label: '无结果搜索列表为空' });
    await visible(page, 'list-empty');
    await visible(page, 'list-empty-clear');
    assertIncludes(await textOf(page, 'list-empty'), '搜索', '搜索无结果文案');
    await click(page, 'list-empty-clear');
    await waitForListCount(page, 22);
    assertEqual(await search.inputValue(), '', '清空搜索后输入框');

    // 作者搜索：苏木（a-quiet-corner、design-of-everyday + 4 封来信 = 6 篇）
    await search.fill('苏木');
    await waitFor(async () => (await listCount(page)) === 6, { timeout: 6000, label: '作者「苏木」命中 6 篇' });
    await click(page, 'search-clear');
    await waitForListCount(page, 22);
  });

  await test('筛选：未读 / 收藏 / 已读视图与计数一致', async () => {
    const before = summarizeDb(await readDb(page));
    assertEqual(before.unread, 20, '筛选前未读数');
    assertEqual(before.read, 2, '筛选前已读数');
    assertEqual(before.starred, 0, '筛选前收藏数');

    await click(page, 'nav-unread');
    await waitForListTitle(page, '未读');
    await waitForListCount(page, before.unread);
    // 已读的是《慢读》（12-21 11:30）与《The Quiet Interface》（12-21 10:00），
    // 所以当前最新未读是《第一封：慢一点的早晨》（12-21 06:30）。
    const firstUnreadText = await L(page, 'article-item').first().innerText();
    assertIncludes(firstUnreadText, '第一封：慢一点的早晨', '未读视图首篇（最新未读）');
    assert(!firstUnreadText.includes('The Quiet Interface'), '已读的《The Quiet Interface》不应出现在未读视图');

    await click(page, 'nav-read');
    await waitForListTitle(page, '已读');
    await waitForListCount(page, before.read);
    const readTexts = await L(page, 'article-item').allInnerTexts();
    assert(readTexts.some((t) => t.includes('慢读：把注意力还给自己')), '已读视图应包含《慢读》');
    assert(readTexts.some((t) => t.includes('The Quiet Interface')), '已读视图应包含《The Quiet Interface》');

    await click(page, 'nav-starred');
    await waitForListTitle(page, '收藏');
    await waitForListCount(page, 0);
    await visible(page, 'list-empty');

    await ensureNavAll(page);
    await waitForListCount(page, 22);
  });

  await test('排序切换：最新 ↔ 最早，sortOrder 持久化到 settings', async () => {
    await ensureNavAll(page);
    assertIncludes(await textOf(page, 'sort-btn'), '最新', '默认排序按钮文案');
    await click(page, 'sort-btn');
    await waitFor(async () => (await textOf(page, 'sort-btn')).includes('最早'), { label: '排序按钮变为「最早」' });
    await waitFor(async () => (await L(page, 'article-item').first().innerText()).includes('第四封：年末，给自己写一封总结'), {
      label: '最早排序首篇为《第四封》',
    });
    await waitForSetting(page, 'sortOrder', 'oldest');
    await click(page, 'sort-btn');
    await waitFor(async () => (await textOf(page, 'sort-btn')).includes('最新'), { label: '排序按钮变回「最新」' });
    await waitFor(async () => (await L(page, 'article-item').first().innerText()).includes('慢读：把注意力还给自己'), {
      label: '最新排序首篇为《慢读》',
    });
    await waitForSetting(page, 'sortOrder', 'newest');
  });

  await test('全部标为已读：toast、未读清零、角标清空、按钮禁用；撤销恢复未读', async () => {
    await ensureNavAll(page);
    const before = summarizeDb(await readDb(page));
    assertEqual(before.unread, 20, '操作前未读数');
    assertEqual(before.read, 2, '操作前已读数');
    assert(!(await L(page, 'mark-all-read-btn').first().isDisabled()), '有未读时「全部标为已读」应可用');

    await click(page, 'mark-all-read-btn');
    await waitForToast(page, new RegExp(`已将\\s*${before.unread}\\s*篇`));
    await waitForCounts(page, { unread: 0, read: before.articles }, { label: '全部已读：unread=0' });
    await waitForNav(page, 'nav-unread', 0);
    await waitForBadge(context, '');
    await waitFor(async () => await L(page, 'mark-all-read-btn').first().isDisabled(), {
      label: '无未读时「全部标为已读」禁用',
    });

    // 撤销
    const action = L(page, 'toast').locator(tid('toast-action')).first();
    await action.waitFor({ state: 'visible', timeout: 4000 });
    assertIncludes(await action.innerText(), '撤销', 'toast 操作按钮');
    await action.click();
    await waitForCounts(page, { unread: before.unread, read: before.read }, { label: '撤销后恢复原未读/已读' });
    await waitForNav(page, 'nav-unread', before.unread);
    await waitForBadge(context, String(before.unread));
    await waitFor(async () => !(await L(page, 'mark-all-read-btn').first().isDisabled()), {
      label: '撤销后「全部标为已读」恢复可用',
    });
  });

  await test('快捷键：? 打开快捷键弹窗、/ 聚焦搜索、输入框内不触发单键、m/s 切换、Esc 关闭', async () => {
    await selectArticle(page, '慢读：把注意力还给自己');
    await page.keyboard.press('?');
    await visible(page, 'shortcuts-modal');
    const shortcutsText = await textOf(page, 'shortcuts-modal');
    assertIncludes(shortcutsText, '快捷键', '快捷键弹窗标题');
    assertIncludes(shortcutsText, '下一篇', '快捷键列表');
    assertIncludes(shortcutsText, '收藏', '快捷键列表');
    await page.keyboard.press('Escape');
    await hidden(page, 'shortcuts-modal');

    // / 聚焦搜索
    await page.keyboard.press('/');
    await waitFor(
      async () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'search-input'),
      { timeout: 4000, label: '/ 聚焦搜索框' }
    );
    // 输入框内输入 j 不应切换文章
    await page.keyboard.type('j');
    await sleep(450);
    assertIncludes(await textOf(page, 'article-title'), '慢读：把注意力还给自己', '输入框内按 j 不切换文章');
    assertEqual(await L(page, 'search-input').first().inputValue(), 'j', '搜索框内容');
    await click(page, 'search-clear');
    await waitForListCount(page, 22);
    await page.keyboard.press('Escape');
    await sleep(150);

    // m / s 快捷键
    const before = await readDb(page);
    const slowBefore = articleByTitle(before, '慢读');
    assertEqual(slowBefore.read, 1, '快捷键测试前《慢读》为已读');
    await page.keyboard.press('m');
    await waitForDb(page, (db) => articleByTitle(db, '慢读').read === 0, { label: 'm 标为未读' });
    await waitForNav(page, 'nav-unread', 21);
    await page.keyboard.press('m');
    await waitForDb(page, (db) => articleByTitle(db, '慢读').read === 1, { label: 'm 再次标为已读' });
    await waitForNav(page, 'nav-unread', 20);
    await page.keyboard.press('s');
    await waitForDb(page, (db) => articleByTitle(db, '慢读').starred === 1, { label: 's 收藏' });
    await waitForNav(page, 'nav-starred', 1);
    await page.keyboard.press('s');
    await waitForDb(page, (db) => articleByTitle(db, '慢读').starred === 0, { label: 's 取消收藏' });
    await waitForNav(page, 'nav-starred', 0);
    await waitForBadge(context, '20');
  });

  /* ═════════════ 5. 全文提取 ═════════════ */
  group('5. 全文提取（自动 + 手动）与内容净化/相对地址重写');

  await test('自动提取全文：短正文文章自动抓取 mock 全文页并渲染懒加载图片/相对链接', async () => {
    await ensureNavAll(page);
    const beforeRequests = server.stats.articleRequests.filter((r) => r.slug === 'a-quiet-corner').length;
    await selectArticle(page, '把世界，收进一个安静的角落');
    await waitForDb(
      page,
      (db) => {
        const article = articleByTitle(db, '把世界，收进一个安静的角落');
        return Boolean(article) && Boolean(article.fullContentHtml) && Number(article.fullContentFetchedAt) > 0;
      },
      { timeout: 20000, label: '全文提取结果写入 IndexedDB' }
    );
    await waitFor(
      async () => (await textOf(page, 'article-content')).includes(FULLTEXT_MARKERS['a-quiet-corner']),
      { timeout: 12000, label: '阅读区渲染全文验证句' }
    );
    const articleRequests = server.stats.articleRequests.filter((r) => r.slug === 'a-quiet-corner');
    assert(articleRequests.length > beforeRequests, 'mock 服务应收到 /articles/a-quiet-corner 的全文抓取请求');
    await waitFor(async () => (await textOf(page, 'fulltext-btn')).includes('查看摘要'), {
      label: '全文模式下按钮显示「查看摘要」',
    });

    const db = await readDb(page);
    const article = articleByTitle(db, '把世界，收进一个安静的角落');
    assertEqual(article.read, 1, '打开全文文章后自动标记已读');
    assertIncludes(article.fullContentHtml, FULLTEXT_MARKERS['a-quiet-corner'], 'fullContentHtml 含全文验证句');
    assertIncludes(article.fullContentText, '安静不是与世隔绝', 'fullContentText 含全文内容');

    // 内容净化与地址重写
    const audit = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="article-content"]');
      const imgs = [...root.querySelectorAll('img')];
      const links = [...root.querySelectorAll('a')];
      return {
        imgCount: imgs.length,
        imgSrcs: imgs.map((img) => img.getAttribute('src')),
        imgDataSrc: imgs.map((img) => img.getAttribute('data-src')),
        imgLoading: imgs.map((img) => img.getAttribute('loading')),
        imgAlt: imgs.map((img) => img.getAttribute('alt')),
        linkCount: links.length,
        links: links.map((a) => ({ href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') })),
        scriptCount: root.querySelectorAll('script, iframe, object, embed, style').length,
        inlineHandlers: [...root.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => /^on/i.test(a.name))).length,
      };
    });
    assert(audit.imgCount >= 2, `全文应包含题图 + 内文图（至少 2 张），实际 ${audit.imgCount}`);
    for (const src of audit.imgSrcs) {
      assert(src && src.startsWith(`${server.url}/media/`), `懒加载图片 src 应被重写为绝对地址：${src}`);
    }
    assert(audit.imgDataSrc.every((v) => v === null), `渲染后不应残留 data-src：${JSON.stringify(audit.imgDataSrc)}`);
    assert(audit.imgLoading.every((v) => v === 'lazy'), '图片应带 loading="lazy"');
    assert(audit.imgAlt.some((v) => v && v.includes('清晨的远山')), '图片 alt 应保留');
    assert(audit.scriptCount === 0, '正文不应包含 script/iframe/style 等危险标签');
    assertEqual(audit.inlineHandlers, 0, '正文不应包含内联事件属性');

    const expectedLink = `${server.url}/articles/slow-reading-in-a-fast-world`;
    const relativeLink = audit.links.find((l) => l.href === expectedLink);
    assert(relativeLink, `相对链接应被重写为绝对地址 ${expectedLink}，实际：${JSON.stringify(audit.links)}`);
    assertEqual(relativeLink.target, '_blank', '正文链接 target');
    assertMatch(relativeLink.rel || '', /noopener/, '正文链接 rel 应含 noopener');
    for (const link of audit.links) {
      assertMatch(link.href || '', /^https?:\/\//, '正文链接必须为 http(s)');
      assertEqual(link.target, '_blank', '所有正文链接应新窗口打开');
    }

    // 懒加载图片实际加载成功（滚动到可见区域后 naturalWidth > 0）
    await waitForImagesLoaded(page);
  });

  await test('全文 / 摘要切换：查看摘要 → 查看全文，正文与按钮文案对应变化', async () => {
    const marker = FULLTEXT_MARKERS['a-quiet-corner'];
    await click(page, 'fulltext-btn');
    await waitFor(async () => !(await textOf(page, 'article-content')).includes(marker), {
      label: '切到摘要后正文不再含全文验证句',
    });
    await waitFor(async () => (await textOf(page, 'fulltext-btn')).includes('查看全文'), {
      label: '摘要模式下按钮显示「查看全文」',
    });
    assertIncludes(await textOf(page, 'article-content'), '我们每天被上万条信息擦肩而过', '摘要模式显示订阅源内容');
    await click(page, 'fulltext-btn');
    await waitFor(async () => (await textOf(page, 'article-content')).includes(marker), {
      label: '切回全文后验证句重新出现',
    });
    await waitFor(async () => (await textOf(page, 'fulltext-btn')).includes('查看摘要'), {
      label: '全文模式下按钮显示「查看摘要」',
    });
  });

  await test('手动提取：关闭自动提取后不自动抓取；点击「提取全文」后抓取并缓存', async () => {
    await openSettings(page);
    await setCheckbox(page, 'setting-auto-fulltext', false);
    await waitForSetting(page, 'autoFetchFullText', false);
    await closeSettings(page);

    await ensureNavAll(page);
    const beforeCount = server.stats.articleRequests.filter((r) => r.slug === 'winter-walk').length;
    await selectArticle(page, '冬日散步：在城市里重新学会「看」');
    await sleep(1800);
    let db = await readDb(page);
    let article = articleByTitle(db, '冬日散步');
    assert(!article.fullContentFetchedAt, '关闭自动提取后不应自动抓取全文');
    assertEqual(
      server.stats.articleRequests.filter((r) => r.slug === 'winter-walk').length,
      beforeCount,
      '关闭自动提取后 mock 服务不应收到全文页请求'
    );
    assertIncludes(await textOf(page, 'article-content'), '不带耳机、不赶路，只带一双眼睛', '此时显示订阅源摘要');
    assert(!(await textOf(page, 'article-content')).includes(FULLTEXT_MARKERS['winter-walk']), '手动提取前不应出现全文验证句');
    await waitFor(async () => (await textOf(page, 'fulltext-btn')).includes('提取全文'), {
      label: '无缓存且关闭自动提取时按钮显示「提取全文」',
    });

    await click(page, 'fulltext-btn');
    await waitForDb(
      page,
      (d) => {
        const a = articleByTitle(d, '冬日散步');
        return Boolean(a) && Boolean(a.fullContentHtml) && Number(a.fullContentFetchedAt) > 0;
      },
      { timeout: 20000, label: '手动提取全文写入 IndexedDB' }
    );
    await waitFor(async () => (await textOf(page, 'article-content')).includes(FULLTEXT_MARKERS['winter-walk']), {
      timeout: 12000,
      label: '手动提取后渲染全文验证句',
    });
    assert(
      server.stats.articleRequests.filter((r) => r.slug === 'winter-walk').length > beforeCount,
      '手动提取应请求 mock 全文页'
    );
    await waitFor(async () => (await textOf(page, 'fulltext-btn')).includes('查看摘要'), {
      label: '提取完成后按钮显示「查看摘要」',
    });

    // 恢复默认：重新开启自动提取
    await openSettings(page);
    await setCheckbox(page, 'setting-auto-fulltext', true);
    await waitForSetting(page, 'autoFetchFullText', true);
    await closeSettings(page);
    db = await readDb(page);
    article = articleByTitle(db, '冬日散步');
    assertEqual(article.read, 1, '打开文章后自动标记已读');
  });

  /* ═════════════ 6. 刷新、ETag/304 与新增文章 ═════════════ */
  group('6. 刷新、ETag 条件请求（304）与新增文章');

  await test('手动刷新：全部命中 If-None-Match → 304，toast「已是最新」，数据不变', async () => {
    await ensureNavAll(page);
    const before = summarizeDb(await readDb(page));
    const notModifiedBefore = server.stats.notModified;
    const conditionalBefore = server.stats.conditional;

    await click(page, 'refresh-btn');
    await waitForToast(page, /已是最新/);
    await waitFor(async () => !(await L(page, 'refresh-btn').first().isDisabled()), {
      timeout: 10000,
      label: '刷新完成后刷新按钮恢复可用',
    });
    await waitForDb(page, (db) => Number(db.meta.find((m) => m.key === 'lastRefreshAt')?.value) > 0, {
      label: 'meta.lastRefreshAt 写入',
    });

    // 5 个订阅源都应收到带 If-None-Match 的条件请求并返回 304
    for (const key of ['weekly', 'design', 'notes', 'letters', 'dynamic']) {
      await waitFor(
        async () => {
          const fs = server.feedStats(key);
          return fs.conditional >= 1 && fs.notModified >= 1 && Boolean(fs.lastIfNoneMatch);
        },
        { timeout: 8000, label: `订阅源 ${key} 命中 If-None-Match → 304` }
      );
    }
    assert(server.stats.notModified - notModifiedBefore >= 5, `一次刷新应至少产生 5 次 304，实际 ${server.stats.notModified - notModifiedBefore}`);
    assert(server.stats.conditional - conditionalBefore >= 5, '一次刷新应至少产生 5 次条件请求');
    for (const key of ['weekly', 'design', 'notes', 'letters', 'dynamic']) {
      assertEqual(server.feedStats(key).lastStatus, 304, `${key} 最近一次响应状态`);
    }

    const after = summarizeDb(await readDb(page));
    assertEqual(after.articles, before.articles, '刷新后文章数不变');
    assertEqual(after.unread, before.unread, '刷新后未读数不变');
    await waitForBadge(context, String(before.unread));
  });

  await test('服务端新增文章后刷新：新增 1 篇、列表/未读/角标更新、ETag 更新', async () => {
    const before = summarizeDb(await readDb(page));
    assertEqual(before.articles, 22, '新增前文章总数');
    // 第 5 节又打开了《把世界，收进一个安静的角落》与《冬日散步》，因此已读 4 / 未读 18。
    assertEqual(before.unread, 18, '新增前未读数');
    assertEqual(before.read, 4, '新增前已读数');
    const added = server.addArticle('dynamic');
    assertEqual(added.slug, 'lab-new-snow', '新增文章 slug');
    const conditionalBefore = server.stats.conditional;
    const notModifiedBefore = server.stats.notModified;

    await click(page, 'refresh-btn');
    await waitForToast(page, /已更新：新增\s*1\s*篇/);
    await waitFor(async () => !(await L(page, 'refresh-btn').first().isDisabled()), {
      timeout: 10000,
      label: '刷新完成后刷新按钮恢复可用',
    });
    await waitForCounts(page, { articles: 23, unread: 19, read: 4 }, { label: '刷新后 23 篇 / 未读 19' });
    await waitForNav(page, 'nav-all', 23);
    await waitForNav(page, 'nav-unread', 19);
    await waitForBadge(context, '19');

    const db = await readDb(page);
    const newArticle = articleByTitle(db, '一场雪之后的清晨');
    assert(newArticle, '新增文章应写入 IndexedDB');
    assertEqual(newArticle.read, 0, '新增文章应为未读');
    assertEqual(newArticle.starred, 0, '新增文章应未收藏');
    assertIncludes(newArticle.link, '/articles/lab-new-snow', '新增文章链接');
    assert(newArticle.contentHtml.includes('昨夜下了一场小雪'), '新增文章正文应保留');

    // 列表刷新：当前在「全部文章」视图，新文章应为最新首篇
    await waitFor(async () => (await L(page, 'article-item').first().innerText()).includes('一场雪之后的清晨'), {
      label: '新文章出现在列表首位',
    });

    // dynamic 源收到带旧 ETag 的请求 → 200；其它源仍 304
    await waitFor(
      async () => {
        const fs = server.feedStats('dynamic');
        return fs.lastStatus === 200 && fs.lastIfNoneMatch;
      },
      { timeout: 8000, label: 'dynamic 源旧 ETag 请求返回 200' }
    );
    assert(server.stats.notModified - notModifiedBefore >= 4, '其余 4 个源应命中 304');
    assert(server.stats.conditional - conditionalBefore >= 5, '本次刷新应至少 5 次条件请求');
    assertEqual(server.feedStats('weekly').lastStatus, 304, 'weekly 本次应 304');

    // 新文章标题也出现在 popup 数据源（后续 popup 测试验证）
    const meta = db.meta.find((m) => m.key === 'lastRefreshSummary');
    assert(meta && meta.value && meta.value.added === 1, `lastRefreshSummary.added 应为 1：${JSON.stringify(meta?.value)}`);
  });

  await test('再次刷新：dynamic 新 ETag 命中 304，不重复新增；meta 更新', async () => {
    const notModifiedBefore = server.feedStats('dynamic').notModified;
    await click(page, 'refresh-btn');
    await waitForToast(page, /已是最新/);
    await waitFor(async () => !(await L(page, 'refresh-btn').first().isDisabled()), {
      timeout: 10000,
      label: '刷新按钮恢复可用',
    });
    await waitFor(
      async () => {
        const fs = server.feedStats('dynamic');
        return fs.notModified > notModifiedBefore && fs.lastStatus === 304;
      },
      { timeout: 8000, label: 'dynamic 新 ETag 命中 304' }
    );
    await waitForCounts(page, { articles: 23, unread: 19, read: 4 }, { label: '刷新后文章数仍为 23' });
    await waitForBadge(context, '19');
  });

  /* ═════════════ 7. 分组与订阅管理 ═════════════ */
  group('7. 分组创建/重命名/删除、编辑订阅、删除订阅');

  await test('新建分组「阅读」并出现在侧栏与分组选择器中', async () => {
    await createFolder(page, '阅读');
    const db = await readDb(page);
    const folder = db.folders.find((f) => f.name === '阅读');
    assert(folder, '分组「阅读」应写入 IndexedDB');
    assertEqual(db.folders.length, 1, '分组总数');
    assert(typeof folder.id === 'string' && folder.id.length > 0, '分组 id 应存在');
    assert(Number.isFinite(Number(folder.order)), '分组 order 应为数字');
    await waitFor(async () => (await L(page, 'folder-item').filter({ hasText: '阅读' }).count()) === 1, {
      label: '侧栏出现分组「阅读」',
    });
  });

  await test('管理弹窗编辑订阅：改标题 + 归入分组「阅读」，侧栏/DB 即时更新', async () => {
    await openManage(page);
    await waitFor(async () => (await L(page, 'manage-feed-row').count()) === 5, { label: '管理弹窗列出 5 个订阅' });
    const row = L(page, 'manage-feed-row').filter({ hasText: '阅读室' }).first();
    await row.waitFor({ state: 'visible', timeout: 8000 });
    await clickIn(row, 'manage-feed-edit');
    await visible(page, 'edit-feed-modal');
    assertEqual(await L(page, 'edit-feed-title').first().inputValue(), '阅读室', '编辑弹窗预填标题');
    assertIncludes(await textOf(page, 'edit-feed-url'), server.feedUrl('notes'), '编辑弹窗展示订阅地址');

    const folderSelect = L(page, 'edit-feed-folder').first();
    const optionLabels = await folderSelect.locator('option').allInnerTexts();
    assert(optionLabels.some((t) => t.includes('阅读')), `编辑弹窗分组选项应含「阅读」：${optionLabels.join(' | ')}`);
    assert(optionLabels.some((t) => /未分组/.test(t)), '编辑弹窗分组选项应含「未分组」');
    const folderId = (await readDb(page)).folders.find((f) => f.name === '阅读').id;
    await folderSelect.selectOption(folderId);
    await L(page, 'edit-feed-title').first().fill('阅读室 · 夜读');
    await click(page, 'edit-feed-save');
    await hidden(page, 'edit-feed-modal');
    await visible(page, 'manage-feeds-modal');
    await waitForToast(page, /订阅已更新/);
    await waitForDb(
      page,
      (db) => {
        const feed = db.feeds.find((f) => f.url === server.feedUrl('notes'));
        return Boolean(feed) && feed.title === '阅读室 · 夜读' && feed.folderId === folderId;
      },
      { label: '订阅标题与分组写入 IndexedDB' }
    );
    await waitFor(async () => (await L(page, 'feed-item').filter({ hasText: '阅读室 · 夜读' }).count()) === 1, {
      label: '侧栏订阅标题更新',
    });
    await closeManage(page);

    // 分组筛选：点击分组 → 只显示该分组 4 篇文章
    const folderRow = await getFolderRow(page, '阅读');
    await folderRow.click();
    await waitForListTitle(page, '阅读');
    await waitForListCount(page, 4);
    const texts = await L(page, 'article-item').allInnerTexts();
    assert(texts.some((t) => t.includes('注意力的艺术')), '分组筛选应包含阅读室文章');
    assert(!texts.some((t) => t.includes('慢读：把注意力还给自己')), '分组筛选不应包含其它订阅文章');
    await ensureNavAll(page);
    await waitForListCount(page, 23);
  });

  await test('分组重命名与删除（临时分组，不影响「阅读」）', async () => {
    await createFolder(page, '临时分组');
    let row = await getFolderRow(page, '临时分组');
    await openRowMenu(page, row);
    await visible(page, 'folder-menu-rename');
    await click(page, 'folder-menu-rename');
    await visible(page, 'add-folder-modal');
    await waitFor(async () => (await L(page, 'add-folder-name').first().inputValue()) === '临时分组', {
      label: '重命名弹窗预填原分组名',
    });
    await L(page, 'add-folder-name').first().fill('临时分组·改名');
    await click(page, 'add-folder-save');
    await hidden(page, 'add-folder-modal');
    await waitForDb(page, (db) => db.folders.some((f) => f.name === '临时分组·改名') && !db.folders.some((f) => f.name === '临时分组'), {
      label: '分组重命名写入 IndexedDB',
    });
    await waitFor(async () => (await L(page, 'folder-item').filter({ hasText: '临时分组·改名' }).count()) === 1, {
      label: '侧栏显示重命名后的分组',
    });

    row = await getFolderRow(page, '临时分组·改名');
    await openRowMenu(page, row);
    await visible(page, 'folder-menu-delete');
    await click(page, 'folder-menu-delete');
    await visible(page, 'confirm-modal');
    assertIncludes(await textOf(page, 'confirm-message'), '临时分组·改名', '删除分组确认文案');
    await click(page, 'confirm-ok');
    await hidden(page, 'confirm-modal');
    await waitForDb(page, (db) => !db.folders.some((f) => f.name === '临时分组·改名') && db.folders.length === 1, {
      label: '分组删除写入 IndexedDB',
    });
    await waitFor(async () => (await L(page, 'folder-item').count()) === 1, { label: '侧栏仅剩 1 个分组' });
  });

  await test('删除订阅「晨间来信」：取消不删除；确认后 feed 与 4 篇文章一并删除、角标更新', async () => {
    await openManage(page);
    const row = L(page, 'manage-feed-row').filter({ hasText: '晨间来信' }).first();
    await row.waitFor({ state: 'visible', timeout: 8000 });
    await clickIn(row, 'manage-feed-delete');
    await visible(page, 'confirm-modal');
    const message = await textOf(page, 'confirm-message');
    assertIncludes(message, '晨间来信', '删除确认文案含订阅标题');
    assertMatch(message, /4\s*篇/, '删除确认文案含文章数 4');
    assertMatch(message, /删除|永久|无法撤销/, '删除确认文案说明后果');

    // 取消：数据不变，返回管理弹窗
    await click(page, 'confirm-cancel');
    await hidden(page, 'confirm-modal');
    await visible(page, 'manage-feeds-modal');
    let db = await readDb(page);
    assertEqual(db.feeds.length, 5, '取消删除后 feeds 数不变');
    assertEqual(db.articles.length, 23, '取消删除后 articles 数不变');

    // 确认删除
    const row2 = L(page, 'manage-feed-row').filter({ hasText: '晨间来信' }).first();
    await clickIn(row2, 'manage-feed-delete');
    await visible(page, 'confirm-modal');
    await click(page, 'confirm-ok');
    await hidden(page, 'confirm-modal');
    await visible(page, 'manage-feeds-modal');
    await waitForToast(page, /已删除.*晨间来信/);
    await waitForDb(
      page,
      (d) =>
        d.feeds.length === 4 &&
        !d.feeds.some((f) => f.url === server.feedUrl('letters')) &&
        d.articles.length === 19 &&
        !d.articles.some((a) => a.title.includes('晨间来信') || a.title.includes('第一封：慢一点的早晨')),
      { label: '删除订阅及其文章（feeds=4, articles=19）' }
    );
    await waitForCounts(page, { unread: 15, read: 4, articles: 19 }, { label: '删除后 19 篇 / 未读 15 / 已读 4' });
    await waitForNav(page, 'nav-unread', 15);
    await waitForBadge(context, '15');
    await closeManage(page);
    await waitFor(async () => (await L(page, 'feed-item').count()) === 4, { label: '侧栏剩 4 个订阅' });
    await ensureNavAll(page);
    await waitForListCount(page, 19);
  });

  /* ═════════════ 8. OPML 导出 / 导入 ═════════════ */
  group('8. OPML 导出与导入');

  let exportedOpmlPath = null;
  let exportedOpml = '';

  await test('导出 OPML：触发下载，文件名/内容包含全部订阅与分组', async () => {
    await openManage(page);
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      click(page, 'manage-export-btn'),
    ]);
    const filename = download.suggestedFilename();
    assertMatch(filename, /^shiguang-rss-\d{8}\.opml$/, '导出文件名');
    exportedOpmlPath = path.join(os.tmpdir(), `sg-e2e-export-${Date.now()}.opml`);
    await download.saveAs(exportedOpmlPath);
    exportedOpml = fs.readFileSync(exportedOpmlPath, 'utf8');
    assertIncludes(exportedOpml, '<opml', 'OPML 根节点');
    assertIncludes(exportedOpml, 'version="2.0"', 'OPML 版本');
    for (const key of ['weekly', 'design', 'notes', 'dynamic']) {
      assertIncludes(exportedOpml, server.feedUrl(key), `导出应包含 ${key} 订阅地址`);
    }
    assert(!exportedOpml.includes(server.feedUrl('letters')), '已删除的「晨间来信」不应出现在导出中');
    assertIncludes(exportedOpml, '阅读', '导出应包含分组「阅读」');
    assertIncludes(exportedOpml, '阅读室 · 夜读', '导出应包含编辑后的订阅标题');
    assertMatch(exportedOpml, /dateCreated/i, '导出应包含 dateCreated');
    await waitForToast(page, /导出/);
    await closeManage(page);
  });

  await test('导入 OPML：已订阅跳过、已删除的重新导入、404 失败；弹窗自动关闭、分组恢复', async () => {
    const fixture = await (await fetch(server.importOpmlUrl())).text();
    await openManage(page);
    await visible(page, 'manage-feeds-modal');
    const input = L(page, 'opml-file-input').first();
    await input.setInputFiles({ name: 'import.opml', mimeType: 'text/x-opml', buffer: Buffer.from(fixture, 'utf8') });

    // 导入开始时若打开了弹窗，应自动关闭
    await hidden(page, 'manage-feeds-modal', { timeout: 10000 });
    await waitForToast(page, /导入完成/, { timeout: 20000 });
    const summaryToast = await waitForToast(
      page,
      /导入完成[：:]\s*导入\s*1\s*个订阅[，,]\s*跳过重复\s*1\s*个[，,]\s*失败\s*1\s*个/,
      { timeout: 12000 }
    );
    assertIncludes(summaryToast, '1', '导入汇总 toast');

    // 失败摘要单独一条 toast
    await waitFor(
      async () => {
        const texts = await L(page, 'toast').allInnerTexts();
        return texts.some((t) => /失效订阅|missing\.xml|404|HTTP/.test(t));
      },
      { timeout: 8000, label: '失败错误摘要 toast' }
    );

    await waitForDb(
      page,
      (db) => {
        const letters = db.feeds.find((f) => f.url === server.feedUrl('letters'));
        const notes = db.feeds.filter((f) => f.url === server.feedUrl('notes'));
        const folder = db.folders.find((f) => f.name === '阅读');
        return (
          db.feeds.length === 5 &&
          Boolean(letters) &&
          letters.title === '晨间来信' &&
          Boolean(folder) &&
          letters.folderId === folder.id &&
          notes.length === 1 &&
          db.articles.length === 23 &&
          db.articles.filter((a) => a.feedId === letters.id).length === 4 &&
          db.folders.some((f) => f.name === '失效')
        );
      },
      { timeout: 20000, label: '导入结果写入 IndexedDB（恢复晨间来信 4 篇，不重复阅读室）' }
    );
    await waitForCounts(page, { articles: 23, unread: 19, read: 4, feeds: 5, folders: 2 }, { label: '导入后 23 篇 / 未读 19 / 5 订阅' });
    await waitForNav(page, 'nav-unread', 19);
    await waitForBadge(context, '19');
    await waitFor(async () => (await L(page, 'feed-item').count()) === 5, { label: '侧栏恢复 5 个订阅' });
    await waitFor(async () => (await L(page, 'folder-item').count()) === 2, { label: '侧栏 2 个分组（阅读 / 失效）' });
    await ensureNavAll(page);
    await waitForListCount(page, 23);
  });

  /* ═════════════ 9. 设置与持久化 ═════════════ */
  group('9. 设置（主题 / 字号 / 刷新间隔 / 图片）、持久化与主题循环');

  await test('设置弹窗默认值：主题/刷新间隔/开关/字号与默认设置一致', async () => {
    await ensureNavAll(page);
    await selectArticle(page, '慢读：把注意力还给自己');
    await waitForImagesLoaded(page);
    await openSettings(page);
    assertEqual(await L(page, 'setting-theme').first().inputValue(), 'system', 'setting-theme 默认值');
    assertEqual(await L(page, 'setting-refresh-interval').first().inputValue(), '30', 'setting-refresh-interval 默认值');
    assertEqual(await L(page, 'setting-sort').first().inputValue(), 'newest', 'setting-sort 默认值');
    assertEqual(await L(page, 'setting-font-size').first().inputValue(), '18', 'setting-font-size 默认值');
    assert(await L(page, 'setting-notify').first().isChecked(), 'setting-notify 默认勾选');
    assert(await L(page, 'setting-mark-read').first().isChecked(), 'setting-mark-read 默认勾选');
    assert(await L(page, 'setting-auto-fulltext').first().isChecked(), 'setting-auto-fulltext 默认勾选');
    assert(await L(page, 'setting-show-images').first().isChecked(), 'setting-show-images 默认勾选');
    const settings = await readSettings(page);
    assert(settings === null || settings.theme === undefined || settings.theme === 'system', `初始 theme 偏好应为 system，实际 ${JSON.stringify(settings?.theme)}`);
  });

  await test('切换深色主题：立即生效并写入 storage / localStorage', async () => {
    await L(page, 'setting-theme').first().selectOption('dark');
    await waitForTheme(page, { theme: 'dark', themePref: 'dark', stored: 'dark' });
    await waitForSetting(page, 'theme', 'dark');
    await visible(page, 'settings-modal');
  });

  await test('修改刷新间隔为 60 分钟、关闭新文章通知、切换自动提取（开→关→开）', async () => {
    await L(page, 'setting-refresh-interval').first().selectOption('60');
    await waitForSetting(page, 'refreshInterval', 60);
    await waitFor(async () => {
      const alarm = await getAlarm(context);
      return alarm && Number(alarm.periodInMinutes) === 60;
    }, { timeout: 8000, label: 'chrome.alarms 刷新间隔更新为 60 分钟' });

    await setCheckbox(page, 'setting-notify', false);
    await waitForSetting(page, 'notifyNewArticles', false);

    await setCheckbox(page, 'setting-auto-fulltext', false);
    await waitForSetting(page, 'autoFetchFullText', false);
    await setCheckbox(page, 'setting-auto-fulltext', true);
    await waitForSetting(page, 'autoFetchFullText', true);
    await visible(page, 'settings-modal');
    await closeSettings(page);
  });

  await test('字号 A- / A+：15–24 边界、正文计算字号、持久化', async () => {
    await waitForFontPx(page, 18);
    assert(!(await L(page, 'font-increase').first().isDisabled()), '18px 时 A+ 应可用');
    for (let target = 19; target <= 24; target += 1) {
      await click(page, 'font-increase');
      await waitForSetting(page, 'readerFontSize', target);
    }
    await waitForFontPx(page, 24);
    await waitFor(async () => await L(page, 'font-increase').first().isDisabled(), {
      label: '24px 时 A+ 禁用（上限）',
    });
    assert(!(await L(page, 'font-decrease').first().isDisabled()), '24px 时 A- 应可用');

    for (let target = 23; target >= 15; target -= 1) {
      await click(page, 'font-decrease');
      await waitForSetting(page, 'readerFontSize', target);
    }
    await waitForFontPx(page, 15);
    await waitFor(async () => await L(page, 'font-decrease').first().isDisabled(), {
      label: '15px 时 A- 禁用（下限）',
    });
    // 恢复到 18px
    for (let target = 16; target <= 18; target += 1) {
      await click(page, 'font-increase');
      await waitForSetting(page, 'readerFontSize', target);
    }
    await waitForFontPx(page, 18);
    await waitFor(async () => !(await L(page, 'font-increase').first().isDisabled()), {
      label: '18px 时 A+ 恢复可用',
    });
  });

  await test('显示文章图片开关：关闭后正文图片隐藏，重新开启后恢复', async () => {
    const img = L(page, 'article-content').locator('img').first();
    await img.waitFor({ state: 'visible', timeout: 8000 });
    await openSettings(page);
    await setCheckbox(page, 'setting-show-images', false);
    await waitForSetting(page, 'showImages', false);
    await closeSettings(page);
    await waitFor(async () => !(await img.isVisible()), { timeout: 6000, label: '关闭图片后正文图片不可见' });
    await openSettings(page);
    await setCheckbox(page, 'setting-show-images', true);
    await waitForSetting(page, 'showImages', true);
    await closeSettings(page);
    await waitFor(async () => await img.isVisible(), { timeout: 6000, label: '重新开启图片后正文图片可见' });
    await waitForImagesLoaded(page);
  });

  await test('刷新页面后设置仍生效：深色主题、字号 18、刷新间隔 60、通知关闭、排序/图片/自动提取', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForReader(page);
    await waitForTheme(page, { theme: 'dark', themePref: 'dark', stored: 'dark' });
    const settings = await readSettings(page);
    assert(settings, 'chrome.storage.local 应存在 settings');
    assertEqual(settings.theme, 'dark', '持久化 theme');
    assertEqual(settings.refreshInterval, 60, '持久化 refreshInterval');
    assertEqual(settings.notifyNewArticles, false, '持久化 notifyNewArticles');
    assertEqual(settings.readerFontSize, 18, '持久化 readerFontSize');
    assertEqual(settings.showImages, true, '持久化 showImages');
    assertEqual(settings.autoFetchFullText, true, '持久化 autoFetchFullText');
    assertEqual(settings.markReadOnOpen, true, '持久化 markReadOnOpen');
    assertEqual(settings.sortOrder, 'newest', '持久化 sortOrder');

    await selectArticle(page, '慢读：把注意力还给自己');
    await waitForFontPx(page, 18);
    await waitForImagesLoaded(page);

    await openSettings(page);
    assertEqual(await L(page, 'setting-theme').first().inputValue(), 'dark', '重载后 setting-theme 回显');
    assertEqual(await L(page, 'setting-refresh-interval').first().inputValue(), '60', '重载后 setting-refresh-interval 回显');
    assertEqual(await L(page, 'setting-font-size').first().inputValue(), '18', '重载后 setting-font-size 回显');
    assert(!(await L(page, 'setting-notify').first().isChecked()), '重载后 setting-notify 回显为未勾选');
    assert(await L(page, 'setting-show-images').first().isChecked(), '重载后 setting-show-images 回显为勾选');
    assert(await L(page, 'setting-auto-fulltext').first().isChecked(), '重载后 setting-auto-fulltext 回显为勾选');
    await closeSettings(page);
  });

  await test('主题切换按钮循环：system → dark → light → system（当前 dark 起步：light → system → dark）', async () => {
    // 当前偏好 dark；点击 1 次 → light
    await click(page, 'theme-toggle');
    await waitForTheme(page, { theme: 'light', themePref: 'light', stored: 'light' });
    await waitForSetting(page, 'theme', 'light');

    // 点击 2 次 → system（系统浅色 → 实际 light）
    await click(page, 'theme-toggle');
    await waitForTheme(page, { theme: 'light', themePref: 'system', stored: 'system' });
    await waitForSetting(page, 'theme', 'system');

    // 点击 3 次 → dark
    await click(page, 'theme-toggle');
    await waitForTheme(page, { theme: 'dark', themePref: 'dark', stored: 'dark' });
    await waitForSetting(page, 'theme', 'dark');
  });

  /* ═════════════ 10. 弹窗页面 ═════════════ */
  group('10. 弹窗页面（popup.html）核心操作');

  let popup = null;

  await test('弹窗数据：未读数、订阅数、最近未读 5 篇与阅读器一致', async () => {
    popup = await openPopup(context, extensionId, { viewport: { width: 380, height: 600 } });
    trackPage(popup, 'main:popup');
    const db = await readDb(page);
    const summary = summarizeDb(db);
    const unreadSorted = db.articles
      .filter((a) => !a.read)
      .sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
    const expectedTop = unreadSorted.slice(0, 5);

    await waitFor(async () => (await textOf(popup, 'popup-unread-count')) === String(summary.unread), {
      label: `popup-unread-count === ${summary.unread}`,
    });
    assertEqual(await textOf(popup, 'popup-feed-count'), String(summary.feeds), 'popup-feed-count');
    const items = L(popup, 'popup-article-item');
    await waitFor(async () => (await items.count()) === expectedTop.length, {
      label: `popup 最近未读 ${expectedTop.length} 篇`,
    });
    const ids = await items.evaluateAll((els) => els.map((el) => el.getAttribute('data-article-id')));
    assertEqual(JSON.stringify(ids), JSON.stringify(expectedTop.map((a) => a.id)), 'popup 最近未读文章顺序/ID');
    const firstText = await items.first().innerText();
    assertIncludes(firstText, expectedTop[0].title, 'popup 首篇标题');
    assertIncludes(firstText, '拾光实验室', 'popup 首篇订阅名');
    await visible(popup, 'popup-article-list');
    assert(!(await L(popup, 'popup-empty').isVisible()), '有未读时不应显示 popup-empty');
    await visible(popup, 'popup-refresh-btn');
    await visible(popup, 'open-reader-btn');
    await visible(popup, 'popup-add-feed-btn');
    await visible(popup, 'popup-manage-btn');
    await visible(popup, 'popup-subscribe-tab-btn');
    await visible(popup, 'popup-theme-btn');
  });

  await test('点击弹窗文章：打开 reader.html?article=<id> 并定位到该文章', async () => {
    const db = await readDb(page);
    const unreadSorted = db.articles.filter((a) => !a.read).sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
    const target = unreadSorted[0];
    const [readerTab] = await Promise.all([
      context.waitForEvent('page', { timeout: 12000 }),
      L(popup, 'popup-article-item').first().click(),
    ]);
    trackPage(readerTab, 'main:popup-article');
    await readerTab.waitForURL((url) => url.href.includes('/reader.html') && url.href.includes(`article=${target.id}`), { timeout: 12000 });
    await waitForReader(readerTab);
    await waitFor(async () => (await textOf(readerTab, 'article-title')).includes(target.title), {
      label: `弹窗打开的文章标题为《${target.title}》`,
    });
    await visible(readerTab, 'article-content');
    await readerTab.close();
    await popup.bringToFront();
  });

  await test('弹窗刷新：已是最新 → 服务端新增后「已更新：新增 1 篇」，未读数与列表更新', async () => {
    await click(popup, 'popup-refresh-btn');
    await waitForPopupToast(popup, /已是最新/, { timeout: 12000 });
    await waitFor(async () => !(await L(popup, 'popup-refresh-btn').first().isDisabled()), {
      timeout: 10000,
      label: 'popup 刷新按钮恢复可用',
    });

    server.addArticle('dynamic', {
      slug: 'lab-popup-new',
      title: '弹窗刷新：新增一篇',
      summary: '在弹窗里点击刷新后出现的新文章。',
      body: '<p>这是通过弹窗刷新新增的文章，用来验证弹窗未读列表与角标同步。</p>',
    });
    await click(popup, 'popup-refresh-btn');
    await waitForPopupToast(popup, /已更新：新增\s*1\s*篇/, { timeout: 12000 });
    await waitFor(async () => !(await L(popup, 'popup-refresh-btn').first().isDisabled()), {
      timeout: 10000,
      label: 'popup 刷新按钮恢复可用',
    });
    await waitForDb(page, (db) => db.articles.length === 24 && db.articles.some((a) => a.title === '弹窗刷新：新增一篇'), {
      label: '弹窗刷新新增文章入库（24 篇）',
    });
    const db = await readDb(page);
    const summary = summarizeDb(db);
    // 上一步从弹窗打开了一篇未读文章，阅读器已将其标为已读（未读 18 / 已读 5），
    // 本次刷新新增 1 篇后为 24 篇 / 未读 19 / 已读 5。
    assertEqual(summary.unread, 19, '弹窗刷新后未读数');
    assertEqual(summary.read, 5, '弹窗刷新后已读数');
    await waitFor(async () => (await textOf(popup, 'popup-unread-count')) === '19', { label: 'popup 未读数更新为 19' });
    await waitFor(async () => (await L(popup, 'popup-article-item').first().innerText()).includes('弹窗刷新：新增一篇'), {
      label: 'popup 列表首篇为新文章',
    });
    await waitForBadge(context, '19');
  });

  await test('订阅当前页面（直接打开 popup）：toast 友好提示且不抛异常', async () => {
    await click(popup, 'popup-subscribe-tab-btn');
    const toastText = await waitForPopupToast(popup, /当前页面|http|无法读取/, { timeout: 6000 });
    assertIncludes(toastText, '当前页面', '订阅当前页面的提示文案');
    const pageCount = context.pages().length;
    await sleep(500);
    assertEqual(context.pages().length, pageCount, '订阅当前页面失败时不应打开新标签');
  });

  await test('弹窗快捷操作：打开阅读器 / 添加订阅 / 管理订阅分别打开对应 reader 页面', async () => {
    const expectNewReader = async (clickTestId, urlPart, modalTestId) => {
      const [tab] = await Promise.all([
        context.waitForEvent('page', { timeout: 12000 }),
        click(popup, clickTestId),
      ]);
      trackPage(tab, `main:popup-${clickTestId}`);
      await tab.waitForURL((url) => url.href.includes('/reader.html') && (!urlPart || url.href.includes(urlPart)), { timeout: 12000 });
      await waitForReader(tab);
      if (modalTestId) await visible(tab, modalTestId);
      await tab.close();
      await popup.bringToFront();
      await sleep(200);
    };
    await expectNewReader('open-reader-btn', '', null);
    await expectNewReader('popup-add-feed-btn', 'add=1', 'add-feed-modal');
    await expectNewReader('popup-manage-btn', 'manage=1', 'manage-feeds-modal');
  });

  await test('弹窗主题按钮：dark → light → system → dark，data-theme / pref / storage / toast 同步', async () => {
    await waitForTheme(popup, { theme: 'dark', themePref: 'dark' });
    await click(popup, 'popup-theme-btn');
    await waitForTheme(popup, { theme: 'light', themePref: 'light', stored: 'light' });
    await waitForSetting(popup, 'theme', 'light');
    await waitForPopupToast(popup, /主题：纸感浅色/, { timeout: 5000 });

    await click(popup, 'popup-theme-btn');
    await waitForTheme(popup, { theme: 'light', themePref: 'system', stored: 'system' });
    await waitForSetting(popup, 'theme', 'system');
    await waitForPopupToast(popup, /主题：跟随系统/, { timeout: 5000 });
    const titleSystem = await L(popup, 'popup-theme-btn').first().getAttribute('title');
    assertIncludes(titleSystem || '', '跟随系统', 'popup-theme-btn title 显示当前偏好');

    await click(popup, 'popup-theme-btn');
    await waitForTheme(popup, { theme: 'dark', themePref: 'dark', stored: 'dark' });
    await waitForSetting(popup, 'theme', 'dark');
    await waitForPopupToast(popup, /主题：夜读深色/, { timeout: 5000 });
  });

  await test('弹窗空状态（全新 profile）：无订阅引导、计数 0、可打开添加订阅', async () => {
    popupSession = await launchExtension({ headless: !HEADFUL });
    const { context: ctxB, extensionId: idB } = popupSession;
    watchContext(ctxB, 'popup-empty');
    const popupB = await openPopup(ctxB, idB, { viewport: { width: 380, height: 600 } });
    await visible(popupB, 'popup-empty');
    await waitFor(async () => (await L(popupB, 'popup-empty').first().getAttribute('data-variant')) === 'no-feeds', {
      label: 'popup 空状态 variant=no-feeds',
    });
    assertIncludes(await textOf(popupB, 'popup-empty'), '还没有订阅', '空状态标题');
    assertEqual(await textOf(popupB, 'popup-unread-count'), '0', '空状态未读数');
    assertEqual(await textOf(popupB, 'popup-feed-count'), '0', '空状态订阅数');
    assert(!(await L(popupB, 'popup-article-list').isVisible()), '空状态不显示文章列表');
    await visible(popupB, 'popup-empty-add-btn');

    const [addTab] = await Promise.all([
      ctxB.waitForEvent('page', { timeout: 12000 }),
      click(popupB, 'popup-empty-add-btn'),
    ]);
    await addTab.waitForURL((url) => url.href.includes('/reader.html') && url.href.includes('add=1'), { timeout: 12000 });
    await waitForReader(addTab);
    await visible(addTab, 'add-feed-modal');
    await closeContext(ctxB, popupSession.userDataDir);
    popupSession = null;
  });

  await test('关闭弹窗后主流程页面仍正常（数据未受影响）', async () => {
    await popup.close();
    await page.bringToFront();
    const db = await readDb(page);
    assertEqual(db.articles.length, 24, '弹窗测试后文章总数仍为 24');
    assertEqual(db.feeds.length, 5, '弹窗测试后订阅数仍为 5');
    await waitForBadge(context, '19');
  });

  /* ═════════════ 11. 代码块语法高亮 ═════════════ */
  group('11. 代码块语法高亮');

  await test('代码块应用 highlight.js 语法着色与语言标签（language-javascript）', async () => {
    await ensureNavAll(page);
    await selectArticle(page, '为思考而生的工具');
    await waitFor(async () => (await page.locator('[data-testid="article-content"] pre code.hljs').count()) >= 1, {
      timeout: 12000,
      label: '代码块已应用 hljs',
    });
    await waitFor(async () => (await page.locator('[data-testid="article-content"] pre .hljs-keyword').count()) >= 1, {
      timeout: 6000,
      label: '代码关键字已着色',
    });
    const info = await page.evaluate(() => {
      const pre = document.querySelector('[data-testid="article-content"] pre');
      const code = pre?.querySelector('code');
      return {
        lang: pre?.dataset.lang || '',
        preHasLang: pre?.classList.contains('has-lang') || false,
        hasHljs: Boolean(code?.classList.contains('hljs')),
        languageClass: code?.className || '',
        keywords: pre?.querySelectorAll('.hljs-keyword').length || 0,
        strings: pre?.querySelectorAll('.hljs-string').length || 0,
        comments: pre?.querySelectorAll('.hljs-comment').length || 0,
        numbers: pre?.querySelectorAll('.hljs-number').length || 0,
        text: code?.textContent || '',
        html: code?.innerHTML || '',
      };
    });
    assertEqual(info.hasHljs, true, '代码块应带 hljs class');
    assertEqual(info.lang, 'javascript', '代码块语言标签');
    assert(info.preHasLang, 'pre 应有 has-lang 以显示语言标签');
    assertIncludes(info.languageClass, 'language-javascript', '代码语言 class');
    // 示例代码含两个 const（const reading / const total）
    assert(info.keywords >= 2, `应高亮 JS 关键字，实际 ${info.keywords}`);
    assert(info.strings >= 1, `应高亮字符串，实际 ${info.strings}`);
    assert(info.comments >= 1, `应高亮注释，实际 ${info.comments}`);
    assert(info.numbers >= 1, `应高亮数字，实际 ${info.numbers}`);
    assertIncludes(info.text, 'const reading', '高亮后代码原文应保留');
    assert(!/<script/i.test(info.html), '高亮结果不应包含 script 标签');
    // 关键字 / 字符串颜色应与代码正文不同，确认不是“全灰”
    const colors = await page.evaluate(() => {
      const pre = document.querySelector('[data-testid="article-content"] pre');
      const pick = (sel) => {
        const el = pre?.querySelector(sel);
        return el ? getComputedStyle(el).color : '';
      };
      return { keyword: pick('.hljs-keyword'), string: pick('.hljs-string'), base: pick('code') };
    });
    assert(colors.keyword && colors.keyword !== colors.base, `关键字应与代码正文颜色不同：${JSON.stringify(colors)}`);
    assert(colors.string && colors.string !== colors.base, `字符串应与代码正文颜色不同：${JSON.stringify(colors)}`);
  });

  /* ═════════════ 12. 稍后阅读 ═════════════ */
  group('12. 稍后阅读（popup 选分组保存当前页 → 阅读器按分组查看 / 移除）');

  let laterPopup = null;
  const laterOne = {
    url: `${server.url}/articles/notes-on-solitude`,
    title: '独处的笔记：与自己好好吃一顿饭',
  };
  const laterTwo = {
    url: `${server.url}/articles/winter-walk`,
    title: '冬日散步',
  };
  let laterFolderId = '';

  const fakeActiveTab = (popupPage, page) =>
    popupPage.evaluate((target) => {
      chrome.tabs.query = async () => [
        { id: 4242, url: target.url, title: target.title },
      ];
      window.dispatchEvent(new Event('focus'));
    }, page);

  const waitForLaterDraft = (popupPage, titlePart, folderId, label) =>
    waitFor(
      async () => {
        const state = await popupPage.evaluate(() => {
          const card = document.querySelector('[data-testid="popup-later-card"]');
          const select = document.querySelector('[data-testid="popup-later-folder"]');
          const title = document.querySelector('[data-testid="popup-later-page-title"]');
          const button = document.querySelector('[data-testid="popup-later-add-btn"]');
          const labelEl = document.getElementById('later-add-label');
          return {
            cardState: card?.dataset.state || '',
            pageTitle: title?.textContent || '',
            folderId: select?.value || '',
            buttonText: labelEl?.textContent || '',
            buttonDisabled: Boolean(button?.disabled),
          };
        });
        if (state.cardState !== 'ready') return null;
        if (!state.pageTitle.includes(titlePart)) return null;
        if (state.folderId !== folderId) return null;
        return state;
      },
      { timeout: 12000, label: label || `popup 稍后阅读卡片就绪（${titlePart}）` },
    );

  await test('popup 稍后阅读：读取当前网页、默认未分组、选择分组保存并自动缓存正文；切换页面后重置为未分组', async () => {
    laterPopup = await openPopup(context, extensionId, { viewport: { width: 380, height: 600 } });
    trackPage(laterPopup, 'main:later-popup');
    await visible(laterPopup, 'popup-later-card');
    await visible(laterPopup, 'popup-later-folder');
    await visible(laterPopup, 'popup-later-add-btn');
    const db0 = await readDb(page);
    const folder = db0.folders.find((item) => item.name === '阅读');
    assert(folder, '应存在分组「阅读」');
    laterFolderId = folder.id;

    // popup 直接作为普通页面打开时，活动标签页是扩展页：先验证友好不可用状态
    await waitFor(
      async () => (await L(laterPopup, 'popup-later-card').first().getAttribute('data-state')) === 'unavailable',
      { timeout: 8000, label: '直接打开 popup 时卡片为不可用状态' },
    );
    assertIncludes(await textOf(laterPopup, 'popup-later-hint'), '当前标签页', '不可用提示应说明当前标签页');

    // 模拟停留在文章网页上：popup 读取当前标签页 URL / 标题
    await fakeActiveTab(laterPopup, laterOne);
    await waitForLaterDraft(laterPopup, '独处的笔记', UNCATEGORIZED_ID, 'popup 读取当前文章页（默认未分组）');
    const optionLabels = await L(laterPopup, 'popup-later-folder').first().locator('option').allInnerTexts();
    assertIncludes(optionLabels[0], '未分组', '分组下拉第一项应为未分组');
    assert(optionLabels.some((text) => text.includes('阅读')), `分组下拉应包含「阅读」：${optionLabels.join(' | ')}`);
    assertEqual(await textOf(laterPopup, 'popup-later-page-host'), '127.0.0.1', '当前页面域名');
    assertEqual(await textOf(laterPopup, 'popup-later-hint'), '选择一个分组，把当前页面存起来稍后再看。', '初始提示');

    // 选择分组「阅读」并保存
    await L(laterPopup, 'popup-later-folder').first().selectOption(folder.id);
    await waitFor(
      async () => (await textOf(laterPopup, 'popup-later-hint')).includes('存起来稍后再看'),
      { label: '选择分组后保持待保存状态' },
    );
    await click(laterPopup, 'popup-later-add-btn');
    await waitForPopupToast(laterPopup, /已加入稍后阅读\s*·\s*阅读/, { timeout: 12000 });
    await waitForDb(
      page,
      (db) => {
        const article = db.articles.find(
          (item) => item.feedId === READ_LATER_FEED_ID && item.link === laterOne.url,
        );
        return Boolean(
          article &&
            article.savedFolderId === folder.id &&
            article.title.includes('独处') &&
            article.fullContentHtml &&
            article.fullContentHtml.includes('独处的能力不是天生的') &&
            article.summary &&
            article.image &&
            article.contentHtml.includes('独处的能力不是天生的') === false,
        );
      },
      { timeout: 20000, label: '稍后阅读文章入库并缓存正文快照' },
    );
    await waitFor(
      async () => {
        const state = await laterPopup.evaluate(() => {
          const card = document.querySelector('[data-testid="popup-later-card"]');
          const button = document.querySelector('[data-testid="popup-later-add-btn"]');
          return {
            cardState: card?.dataset.state || '',
            label: document.getElementById('later-add-label')?.textContent || '',
            disabled: Boolean(button?.disabled),
            hint: document.getElementById('later-hint')?.textContent || '',
          };
        });
        return state.cardState === 'saved' && state.label === '已加入稍后阅读' && state.disabled && state.hint.includes('正文已缓存');
      },
      { timeout: 20000, label: 'popup 显示已加入且正文已缓存' },
    );

    // 切换到另一篇文章网页：分组重置为未分组，默认保存到未分组
    await fakeActiveTab(laterPopup, laterTwo);
    await waitForLaterDraft(laterPopup, '冬日散步', UNCATEGORIZED_ID, '切换页面后重置为未分组');
    assertEqual(await L(laterPopup, 'popup-later-folder').first().inputValue(), UNCATEGORIZED_ID, '新页面默认分组');
    await click(laterPopup, 'popup-later-add-btn');
    await waitForPopupToast(laterPopup, /已加入稍后阅读\s*·\s*未分组/, { timeout: 12000 });
    await waitForDb(
      page,
      (db) => {
        const article = db.articles.find(
          (item) => item.feedId === READ_LATER_FEED_ID && item.link === laterTwo.url,
        );
        return Boolean(
          article &&
            article.savedFolderId === null &&
            article.fullContentHtml &&
            article.fullContentHtml.includes(FULLTEXT_MARKERS['winter-walk']),
        );
      },
      { timeout: 20000, label: '第二篇稍后阅读入库（未分组）并缓存正文' },
    );
    const dbAfterAdd = await readDb(page);
    assertEqual(dbAfterAdd.articles.filter((article) => article.feedId === READ_LATER_FEED_ID).length, 2, '稍后阅读文章数');
    assertEqual(dbAfterAdd.feeds.length, 5, '不应创建真实订阅源');
    assertEqual(dbAfterAdd.articles.length, 26, '文章总数 24 + 2');
    await laterPopup.close();
    laterPopup = null;
    await page.bringToFront();
  });

  await test('阅读器：稍后阅读导航 / 分组行 / 普通分组包含保存页 / 正文与“移除”按钮', async () => {
    await ensureNavAll(page);
    await waitForNav(page, 'nav-read-later', 2);
    await click(page, 'nav-read-later');
    await waitForListTitle(page, '稍后阅读');
    await waitForListCount(page, 2);
    await waitFor(
      async () => (await L(page, 'later-group-item').count()) === 2,
      { timeout: 8000, label: '侧栏出现 2 个稍后阅读分组行（阅读 / 未分组）' },
    );
    await visible(page, 'later-group-item');
    const laterGroupIds = await L(page, 'later-group-item').evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-folder-id')),
    );
    assert(laterGroupIds.includes(laterFolderId), '分组行应包含「阅读」');
    assert(laterGroupIds.includes(UNCATEGORIZED_ID), '分组行应包含「未分组」');

    const itemTexts = await L(page, 'article-item').allInnerTexts();
    assert(itemTexts.some((text) => text.includes('稍后阅读 · 阅读')), `列表应显示「稍后阅读 · 阅读」：${itemTexts.join(' | ')}`);
    assert(itemTexts.some((text) => text.includes('稍后阅读 · 未分组')), `列表应显示「稍后阅读 · 未分组」：${itemTexts.join(' | ')}`);

    // 点击侧栏「阅读」分组下的稍后阅读行 → 仅显示该分组的保存页
    await page.locator(`[data-testid="later-group-item"][data-folder-id="${laterFolderId}"]`).click();
    await waitForListTitle(page, '稍后阅读 · 阅读');
    await waitForListCount(page, 1);
    const savedItem = L(page, 'article-item').first();
    assertIncludes(await savedItem.innerText(), '独处', '分组内应显示《独处的笔记》');
    await savedItem.click();
    await waitFor(async () => (await textOf(page, 'article-title')).includes('独处'), { label: '阅读区显示保存的文章' });
    await waitFor(async () => (await textOf(page, 'article-content')).includes('独处的能力不是天生的'), {
      timeout: 10000,
      label: '阅读区渲染缓存的全文快照',
    });
    assertIncludes(await textOf(page, 'article-feed'), '稍后阅读 · 阅读', '阅读区订阅标签');
    await visible(page, 'remove-later-btn');
    await waitFor(async () => (await textOf(page, 'fulltext-btn')).includes('查看摘要'), {
      label: '缓存全文后按钮显示查看摘要',
    });
    await waitForDb(
      page,
      (db) => db.articles.some((article) => article.feedId === READ_LATER_FEED_ID && article.link === laterOne.url && article.read === 1),
      { label: '打开稍后阅读文章后自动标记已读' },
    );

    // 返回「稍后阅读」全部，打开未分组保存页并验证正文 / 标签
    await click(page, 'nav-read-later');
    await waitForListTitle(page, '稍后阅读');
    await waitForListCount(page, 2);
    const secondItem = L(page, 'article-item').filter({ hasText: '冬日散步' }).first();
    await secondItem.click();
    await waitFor(async () => (await textOf(page, 'article-title')).includes('冬日散步'), { label: '阅读区显示冬日散步' });
    await waitFor(async () => (await textOf(page, 'article-content')).includes(FULLTEXT_MARKERS['winter-walk']), {
      timeout: 10000,
      label: '未分组保存页渲染全文快照',
    });
    assertIncludes(await textOf(page, 'article-feed'), '稍后阅读 · 未分组', '未分组保存页标签');
    await visible(page, 'remove-later-btn');

    // 普通分组视图也包含保存到该分组的稍后阅读文章（与订阅文章一起）
    const folderRow = L(page, 'folder-item').filter({ hasText: '阅读' }).first();
    await folderRow.click();
    await waitForListTitle(page, '阅读');
    await waitFor(async () => (await listCount(page)) >= 5, { label: '分组视图包含订阅文章与稍后阅读' });
    const folderTexts = await L(page, 'article-item').allInnerTexts();
    assert(folderTexts.some((text) => text.includes('独处')), '分组视图应包含保存到该分组的稍后阅读文章');
    assert(folderTexts.some((text) => text.includes('阅读室')), '分组视图仍应包含该分组的订阅文章');
    await click(page, 'nav-read-later');
    await waitForListCount(page, 2);
  });

  await test('移除稍后阅读：确认弹窗、自动打开相邻文章、最后清空后显示空状态并不影响其他数据', async () => {
    const secondItem = L(page, 'article-item').filter({ hasText: '冬日散步' }).first();
    await secondItem.click();
    await waitFor(async () => (await textOf(page, 'article-title')).includes('冬日散步'), { label: '重新选中冬日散步' });
    await visible(page, 'remove-later-btn');
    await click(page, 'remove-later-btn');
    await visible(page, 'confirm-modal');
    const message = await textOf(page, 'confirm-message');
    assertIncludes(message, '冬日散步', '移除确认文案包含标题');
    assertIncludes(message, '原文网页不会受影响', '移除确认文案说明原文不受影响');
    await click(page, 'confirm-ok');
    await hidden(page, 'confirm-modal');
    await waitForDb(
      page,
      (db) => db.articles.filter((article) => article.feedId === READ_LATER_FEED_ID).length === 1,
      { timeout: 12000, label: '移除一篇稍后阅读后剩余 1 篇' },
    );
    await waitForListCount(page, 1);
    await waitFor(async () => (await textOf(page, 'article-title')).includes('独处'), {
      timeout: 10000,
      label: '移除后自动打开相邻的稍后阅读文章',
    });
    await visible(page, 'remove-later-btn');

    // 移除最后一篇 → 空状态、侧栏计数与分组行归零
    await click(page, 'remove-later-btn');
    await visible(page, 'confirm-modal');
    await click(page, 'confirm-ok');
    await hidden(page, 'confirm-modal');
    await waitForDb(
      page,
      (db) => db.articles.filter((article) => article.feedId === READ_LATER_FEED_ID).length === 0,
      { timeout: 12000, label: '全部稍后阅读已移除' },
    );
    await waitForListTitle(page, '稍后阅读');
    await waitFor(async () => (await listCount(page)) === 0, { label: '稍后阅读列表清空' });
    await visible(page, 'list-empty');
    assertIncludes(await textOf(page, 'list-empty'), '还没有稍后阅读', '空状态标题');
    await waitForNav(page, 'nav-read-later', 0);
    await waitFor(async () => (await L(page, 'later-group-item').count()) === 0, {
      timeout: 8000,
      label: '侧栏稍后阅读分组行消失',
    });
    const dbFinal = await readDb(page);
    assertEqual(dbFinal.articles.length, 24, '移除后文章总数回到 24');
    assertEqual(dbFinal.feeds.length, 5, '订阅数仍为 5');
    await page.locator('[data-testid="article-list"]').first().waitFor({ state: 'visible' }).catch(() => {});
    await visible(page, 'list-empty');
  });

  /* ═════════════ 13. 响应式与布局 ═════════════ */
  group('13. 响应式布局、三栏不重叠、窄屏返回列表');

  let layoutPage = null;

  await test('1440×900 三栏布局：侧栏 256 / 阅读区居中 / 右侧列表 300，不重叠、正文版心 ≤800、无横向溢出', async () => {
    layoutPage = await openReader(context, extensionId, { viewport: { width: 1440, height: 900 } });
    trackPage(layoutPage, 'main:layout');
    await waitForReader(layoutPage);
    await ensureNavAll(layoutPage);
    await selectArticle(layoutPage, '慢读：把注意力还给自己');
    await waitForImagesLoaded(layoutPage);
    await waitFor(async () => (await L(layoutPage, 'article-content').locator('p').count()) >= 3, { label: '正文段落渲染' });

    const rects = await layoutPage.evaluate(() => {
      const box = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return {
          x: +b.x.toFixed(1),
          y: +b.y.toFixed(1),
          top: +b.top.toFixed(1),
          left: +b.left.toFixed(1),
          width: +b.width.toFixed(1),
          height: +b.height.toFixed(1),
          right: +b.right.toFixed(1),
          bottom: +b.bottom.toFixed(1),
        };
      };
      const listPane = document.getElementById('article-list-pane');
      const reader = document.querySelector('[data-testid="reader-pane"]');
      const title = document.querySelector('[data-testid="article-title"]');
      const content = document.querySelector('[data-testid="article-content"]');
      const toolbar = document.getElementById('reader-toolbar');
      return {
        vw: window.innerWidth,
        vh: window.innerHeight,
        sidebar: box(document.querySelector('[data-testid="sidebar"]')),
        listPane: box(listPane),
        articleList: box(document.querySelector('[data-testid="article-list"]')),
        reader: box(reader),
        title: box(title),
        content: box(content),
        toolbar: box(toolbar),
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        readerScrollWidth: reader ? reader.scrollWidth : 0,
        readerClientWidth: reader ? reader.clientWidth : 0,
      };
    });

    assertEqual(rects.vw, 1440, '视口宽');
    assertEqual(rects.vh, 900, '视口高');
    for (const key of ['sidebar', 'listPane', 'articleList', 'reader', 'title', 'content', 'toolbar']) {
      assert(rects[key], `布局元素缺失：${key}`);
    }

    // 三栏宽度与位置（>1180：侧栏 256 在左，阅读区居中，文章列表 300 在右）
    near(rects.sidebar.x, 0, 1, '侧栏 x');
    near(rects.sidebar.width, 256, 3, '侧栏宽度（256px）');
    near(rects.sidebar.height, 900, 2, '侧栏高度');
    near(rects.reader.x, 256, 4, '阅读区 x');
    near(rects.reader.width, 884, 4, '阅读区宽度（自适应）');
    near(rects.reader.right, 1140, 3, '阅读区右边界');
    assert(rects.reader.width >= 800, `阅读区宽度应 >= 800，实际 ${rects.reader.width}`);
    near(rects.reader.height, 900, 2, '阅读区高度');
    near(rects.listPane.x, 1140, 3, '文章列表 x（右侧）');
    near(rects.listPane.width, 300, 3, '文章列表宽度（300px）');
    near(rects.listPane.right, 1440, 2, '文章列表右边界');

    // 不重叠：侧栏 | 阅读区 | 文章列表
    assert(rects.sidebar.right <= rects.reader.x + 1, `侧栏与阅读区重叠：sidebar.right=${rects.sidebar.right}, reader.x=${rects.reader.x}`);
    assert(rects.reader.right <= rects.listPane.x + 1, `阅读区与列表栏重叠：reader.right=${rects.reader.right}, list.x=${rects.listPane.x}`);
    assert(rects.articleList.x >= rects.listPane.x - 1 && rects.articleList.right <= rects.listPane.right + 1, '文章列表应位于列表栏内');

    // 正文版心、居中与标题/正文不重叠
    assert(rects.content.width <= 800, `正文版心应 <= 800px（含内边距容差），实际 ${rects.content.width}`);
    assert(rects.content.width >= 560, `正文版心不应过窄，实际 ${rects.content.width}`);
    assert(rects.content.x >= rects.reader.x + 20, `正文左侧留白不足：content.x=${rects.content.x}, reader.x=${rects.reader.x}`);
    assert(rects.content.right <= rects.reader.right - 20, `正文右侧留白不足：content.right=${rects.content.right}, reader.right=${rects.reader.right}`);
    const contentCenter = rects.content.x + rects.content.width / 2;
    const readerCenter = rects.reader.x + rects.reader.width / 2;
    near(contentCenter, readerCenter, 2, '正文在阅读区内水平居中');
    // 列表 300 与侧栏 256 分列两侧后，文章栏中心距视口中心仅约 22px
    assert(Math.abs(contentCenter - 720) <= 30, `文章栏应尽量靠近视口中心 720px，实际中心 ${contentCenter}`);
    assert(rects.title.bottom <= rects.content.top + 4, `标题与正文重叠：title.bottom=${rects.title.bottom}, content.top=${rects.content.top}`);
    assert(rects.title.width <= 800, `标题宽度应受版心约束，实际 ${rects.title.width}`);

    // 工具栏与阅读区
    assert(rects.toolbar.y >= 0 && rects.toolbar.bottom <= 120, `工具栏应位于阅读区顶部，实际 y=${rects.toolbar.y}, bottom=${rects.toolbar.bottom}`);
    assert(rects.toolbar.x >= rects.reader.x - 1 && rects.toolbar.right <= rects.reader.right + 1, '工具栏应位于阅读区内');

    // 无横向溢出
    assert(rects.docScrollWidth <= rects.vw + 1, `页面横向溢出：scrollWidth=${rects.docScrollWidth}, vw=${rects.vw}`);
    assert(rects.bodyScrollWidth <= rects.vw + 1, `body 横向溢出：scrollWidth=${rects.bodyScrollWidth}, vw=${rects.vw}`);

    // 关键元素可见
    for (const id of ['sidebar', 'article-list', 'reader-pane', 'article-title', 'article-content', 'refresh-btn', 'search-input', 'sort-btn', 'mark-all-read-btn', 'nav-all', 'nav-unread', 'add-feed-btn', 'manage-feeds-btn', 'settings-btn']) {
      await visible(layoutPage, id);
    }
    for (const id of ['star-btn', 'read-toggle-btn', 'fulltext-btn', 'open-original', 'font-decrease', 'font-increase', 'theme-toggle']) {
      await visible(layoutPage, id);
      const b = await L(layoutPage, id).first().boundingBox();
      assert(b && b.x >= rects.reader.x - 2 && b.x + b.width <= rects.reader.right + 2 && b.y >= 0 && b.y + b.height <= 120, `${id} 应位于阅读区顶部工具栏内：${JSON.stringify(b)}`);
    }
  });

  await test('820×900 抽屉模式：侧栏默认收起，sidebar-toggle 打开，遮罩 / Esc / sidebar-close 关闭', async () => {
    assert(layoutPage, '布局页面未创建');
    await layoutPage.setViewportSize({ width: 820, height: 900 });
    await sleep(450);
    await waitSidebar(layoutPage, false);
    await visible(layoutPage, 'sidebar-toggle');
    await visible(layoutPage, 'article-list');

    // 打开抽屉
    await click(layoutPage, 'sidebar-toggle');
    await waitSidebar(layoutPage, true);
    await visible(layoutPage, 'sidebar-close');

    // 点击遮罩关闭（侧栏右侧区域）
    await layoutPage.mouse.click(700, 450);
    await waitSidebar(layoutPage, false);

    // Esc 关闭
    await click(layoutPage, 'sidebar-toggle');
    await waitSidebar(layoutPage, true);
    await layoutPage.keyboard.press('Escape');
    await waitSidebar(layoutPage, false);

    // 关闭按钮
    await click(layoutPage, 'sidebar-toggle');
    await waitSidebar(layoutPage, true);
    await click(layoutPage, 'sidebar-close');
    await waitSidebar(layoutPage, false);
    await visible(layoutPage, 'article-list');
  });

  await test('390×844 窄屏：列表全宽；选中文章全屏阅读（#app.is-reading）；back-to-list / Esc 返回列表', async () => {
    const mobile = await openReader(context, extensionId, { viewport: { width: 390, height: 844 } });
    trackPage(mobile, 'main:mobile');
    await waitForReader(mobile);
    await waitFor(async () => (await listCount(mobile)) === 24, { label: '窄屏列表 24 篇' });
    await waitSidebar(mobile, false);
    await visible(mobile, 'article-list');
    await visible(mobile, 'sidebar-toggle');
    assert(!(await L(mobile, 'reader-pane').isVisible()), '窄屏未选文章时阅读区应隐藏，列表全宽');
    assert(!(await L(mobile, 'back-to-list').isVisible()), '未进入阅读时不应显示返回列表按钮');

    // 选中文章 → 全屏阅读
    await L(mobile, 'article-item').first().click();
    await waitFor(async () => mobile.evaluate(() => document.getElementById('app')?.classList.contains('is-reading')), {
      label: '#app 添加 is-reading',
    });
    await visible(mobile, 'back-to-list');
    await visible(mobile, 'reader-pane');
    await visible(mobile, 'article-title');
    await visible(mobile, 'article-content');
    // 等待 220ms 的滑入动画结束再量布局（否则会量到 transition 中间态）。
    await waitFor(
      async () => {
        const rect = await mobile.evaluate(() => {
          const r = document.querySelector('[data-testid="reader-pane"]').getBoundingClientRect();
          return { x: r.x, width: r.width, height: r.height };
        });
        return rect.x <= 1 && Math.abs(rect.width - 390) <= 1 && Math.abs(rect.height - 844) <= 1;
      },
      { timeout: 4000, label: '窄屏阅读区滑入动画结束' },
    );
    const readingRect = await mobile.evaluate(() => {
      const reader = document.querySelector('[data-testid="reader-pane"]').getBoundingClientRect();
      const content = document.querySelector('[data-testid="article-content"]').getBoundingClientRect();
      return {
        reader: { x: +reader.x.toFixed(1), y: +reader.y.toFixed(1), width: +reader.width.toFixed(1), height: +reader.height.toFixed(1) },
        content: { x: +content.x.toFixed(1), width: +content.width.toFixed(1), right: +content.right.toFixed(1) },
        vw: window.innerWidth,
        vh: window.innerHeight,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
      };
    });
    near(readingRect.reader.x, 0, 1, '窄屏阅读区 x');
    near(readingRect.reader.y, 0, 1, '窄屏阅读区 y');
    near(readingRect.reader.width, 390, 1, '窄屏阅读区宽度');
    near(readingRect.reader.height, 844, 1, '窄屏阅读区高度');
    assert(readingRect.content.x >= 12, `窄屏正文左侧留白不足：${readingRect.content.x}`);
    assert(readingRect.content.right <= 390 - 12, `窄屏正文右侧留白不足：${readingRect.content.right}`);
    assert(readingRect.docScrollWidth <= 391, `窄屏页面横向溢出：${readingRect.docScrollWidth}`);
    assert(readingRect.bodyScrollWidth <= 391, `窄屏 body 横向溢出：${readingRect.bodyScrollWidth}`);

    // 返回列表
    await click(mobile, 'back-to-list');
    await waitFor(async () => mobile.evaluate(() => !document.getElementById('app')?.classList.contains('is-reading')), {
      label: 'back-to-list 移除 is-reading',
    });
    await visible(mobile, 'article-list');
    await waitFor(async () => !(await L(mobile, 'reader-pane').isVisible()), { label: '返回列表后阅读区隐藏' });
    assert(!(await L(mobile, 'back-to-list').isVisible()), '返回列表后 back-to-list 应隐藏');
    assert((await listCount(mobile)) === 24, '返回列表后文章列表仍为 24 篇');

    // Esc 也能返回
    await L(mobile, 'article-item').first().click();
    await waitFor(async () => mobile.evaluate(() => document.getElementById('app')?.classList.contains('is-reading')), {
      label: '再次进入阅读模式',
    });
    await mobile.keyboard.press('Escape');
    await waitFor(async () => mobile.evaluate(() => !document.getElementById('app')?.classList.contains('is-reading')), {
      label: 'Esc 退出阅读模式',
    });
    await visible(mobile, 'article-list');
    await mobile.close();
  });

  /* ═════════════ 14. 清空全部数据 ═════════════ */
  group('14. 清空全部数据（保留设置）');

  await test('设置 → 清空全部数据：取消不生效；确认后回到 onboarding、数据清空、设置保留', async () => {
    const clearPage = await openReader(context, extensionId, { viewport: { width: 1440, height: 900 } });
    trackPage(clearPage, 'main:clear');
    await waitForReader(clearPage);
    const before = summarizeDb(await readDb(clearPage));
    assertEqual(before.feeds, 5, '清空前 feeds');
    assertEqual(before.articles, 24, '清空前 articles');

    await openSettings(clearPage);
    await click(clearPage, 'settings-clear-btn');
    await visible(clearPage, 'confirm-modal');
    const confirmText = await textOf(clearPage, 'confirm-message');
    assertMatch(confirmText, /清空|删除|移除/, '清空确认文案');
    await click(clearPage, 'confirm-cancel');
    await hidden(clearPage, 'confirm-modal');
    await visible(clearPage, 'settings-modal');
    let db = await readDb(clearPage);
    assertEqual(db.feeds.length, 5, '取消清空后 feeds 不变');
    assertEqual(db.articles.length, 24, '取消清空后 articles 不变');

    await click(clearPage, 'settings-clear-btn');
    await visible(clearPage, 'confirm-modal');
    await click(clearPage, 'confirm-ok');
    await hidden(clearPage, 'confirm-modal');
    await hidden(clearPage, 'settings-modal', { timeout: 12000 });
    await waitForDb(clearPage, (d) => d.feeds.length === 0 && d.articles.length === 0 && d.folders.length === 0, {
      timeout: 12000,
      label: '清空后 IndexedDB 为空',
    });
    await visible(clearPage, 'onboarding');
    await visible(clearPage, 'onboarding-add-btn');
    await visible(clearPage, 'list-empty');
    await waitFor(async () => (await L(clearPage, 'feed-item').count()) === 0, { label: '清空后侧栏无订阅' });
    await waitForNav(clearPage, 'nav-all', 0);
    await waitForNav(clearPage, 'nav-unread', 0);
    await waitForBadge(context, '');
    // 设置保留
    const settings = await readSettings(clearPage);
    assert(settings, '清空数据后 settings 应保留');
    assertEqual(settings.theme, 'dark', '清空后保留 theme');
    assertEqual(settings.refreshInterval, 60, '清空后保留 refreshInterval');
    assertEqual(settings.notifyNewArticles, false, '清空后保留 notifyNewArticles');
    assertEqual(settings.readerFontSize, 18, '清空后保留 readerFontSize');
    await waitForTheme(clearPage, { theme: 'dark', themePref: 'dark' });
    await clearPage.close();
  });

  /* ═════════════ 15. 控制台错误与未捕获异常 ═════════════ */
  group('15. 控制台错误、未捕获异常与本地资源请求');

  await test('全流程无 console.error / pageerror / 本地资源失败', async () => {
    // 等待最后一批异步任务（toast 消失、后台广播）落定
    await sleep(800);
    const summary = summarizeErrors(collectors);
    const report = {
      pages: collectors.length,
      hardErrors: summary.hardErrors,
      failedRequests: summary.failedRequests,
      badResponses: summary.badResponses,
      warnings: summary.warnings,
    };
    if (summary.hardErrors.length || summary.failedRequests.length || summary.badResponses.length) {
      const detail = [
        ...summary.hardErrors.map((e) => `console/pageerror: ${e}`),
        ...summary.failedRequests.map((e) => `requestfailed: ${e}`),
        ...summary.badResponses.map((e) => `bad response: ${e}`),
      ].join('\n        ');
      throw new Error(`发现 ${summary.hardErrors.length} 条控制台/未捕获错误、${summary.failedRequests.length} 条失败请求、${summary.badResponses.length} 条 4xx/5xx 本地响应：\n        ${detail}`);
    }
    if (summary.warnings.length) {
      console.log(`  info  控制台 warning（非失败，供参考）：`);
      for (const warning of summary.warnings.slice(0, 12)) console.log(`        - ${warning}`);
    }
    console.log(`  info  已检查 ${report.pages} 个页面/标签，控制台错误 0，未捕获异常 0，本地资源失败 0`);
  });
}

/** 弹窗 toast 文本（隐藏时返回空字符串）。 */
async function waitForPopupToast(popup, pattern, { timeout = 9000 } = {}) {
  const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  return waitFor(
    async () => {
      const text = await popup.evaluate(() => {
        const el = document.querySelector('[data-testid="popup-toast"]');
        if (!el || el.hidden) return '';
        return (el.textContent || '').trim();
      });
      return regex.test(text) ? text : null;
    },
    { timeout, interval: 100, label: `popup-toast 匹配 ${regex}` }
  );
}

/* ────────────────────────── 入口 ────────────────────────── */

let fatal = null;
try {
  await main();
} catch (error) {
  fatal = error;
  exitCode = 1;
  console.error('\n[E2E 运行中断]', error?.stack || error);
} finally {
  try {
    if (session && !KEEP_PROFILE) await closeContext(session.context, session.userDataDir);
    else if (session && KEEP_PROFILE) console.log(`\n保留 profile：${session.userDataDir}`);
  } catch (error) {
    console.error('关闭主浏览器上下文失败：', error?.message || error);
  }
  try {
    if (popupSession) await closeContext(popupSession.context, popupSession.userDataDir);
  } catch {
    // ignore
  }
  try {
    if (exportedOpmlPath && fs.existsSync(exportedOpmlPath)) fs.rmSync(exportedOpmlPath, { force: true });
  } catch {
    // ignore
  }
  try {
    await server.close();
  } catch {
    // ignore
  }
}

/* ────────────────────────── 汇总 ────────────────────────── */

const passed = results.filter((r) => r.ok);
const failed = results.filter((r) => !r.ok);

console.log('\n════════════════════ E2E 汇总 ════════════════════');
if (failed.length) {
  console.log(`失败项（${failed.length}）：`);
  for (const item of failed) {
    console.log(`  ✗ [${item.group}] ${item.name}`);
    console.log(`      ${String(item.error?.message || item.error).split('\n')[0]}`);
  }
  console.log('');
}
console.log(`通过 ${passed.length} / ${results.length}，失败 ${failed.length}${fatal ? '（运行中断）' : ''}`);
console.log(`耗时 ${((Date.now() - runStartedAt) / 1000).toFixed(1)}s`);
console.log(`截图目录：${SCREENSHOT_DIR}（由 npm run screenshots 生成）`);

if (fatal || failed.length) exitCode = 1;
process.exit(exitCode);
