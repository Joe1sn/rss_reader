/**
 * 拾光 RSS — E2E Playwright 测试基座
 *
 * 用 playwright-core 启动系统 Chromium 145 并加载扩展根目录，提供：
 *   - launchExtension(): 启动持久化上下文、等待 service worker、解析 extensionId
 *   - openReader() / openPopup(): 打开扩展页面并等待根节点渲染
 *   - attachErrorCollector(): 收集 console error / pageerror / 失败请求
 *   - readDb() / readSettings() / getBadge(): 直接读取 IndexedDB、chrome.storage 与角标
 *   - waitFor() / waitForToast() / waitForDb(): 轮询等待
 *   - takeScreenshot(): 输出到 docs/screenshots/
 *
 * 说明：E2E 运行需要能 spawn Chromium（danger-full-access）；在受限沙箱里
 * 会报 `spawn EPERM`，这是环境限制，不是测试失败。
 */

import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(E2E_DIR, '..', '..');
export const SCREENSHOT_DIR = path.join(ROOT, 'docs', 'screenshots');
export const DB_NAME = 'shiguang_rss';

/** 系统 Chromium 145（与 ARCHITECTURE 第 8 节一致）；可用 SG_CHROME_PATH 覆盖。 */
export const CHROME_PATH =
  process.env.SG_CHROME_PATH ||
  path.join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1208', 'chrome-win64', 'chrome.exe');

export const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询等待异步条件成立；超时抛出带 label 的错误。
 * @template T
 * @param {() => Promise<T>|T} fn 返回真值即成功
 * @param {{ timeout?: number, interval?: number, label?: string }} [options]
 * @returns {Promise<T>}
 */
export async function waitFor(fn, { timeout = 10000, interval = 100, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  const suffix = lastError ? `（最后一次错误：${lastError.message}）` : '';
  throw new Error(`等待超时（${timeout}ms）：${label}${suffix}`);
}

function assertChromeExists() {
  if (!fs.existsSync(CHROME_PATH)) {
    throw new Error(
      `找不到 Chromium：${CHROME_PATH}\n请确认已安装 ms-playwright chromium-1208，或通过环境变量 SG_CHROME_PATH 指定 chrome.exe 路径。`
    );
  }
}

/**
 * 启动带扩展的 Chromium 持久化上下文。
 * @param {{ userDataDir?: string, headless?: boolean, viewport?: {width:number,height:number}, slowMo?: number, timeout?: number }} [options]
 */
export async function launchExtension({
  userDataDir,
  headless = true,
  viewport = DEFAULT_VIEWPORT,
  slowMo = 0,
  timeout = 30000,
} = {}) {
  assertChromeExists();
  const dir = userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'sg-e2e-'));
  const context = await chromium.launchPersistentContext(dir, {
    executablePath: CHROME_PATH,
    headless,
    viewport,
    slowMo,
    acceptDownloads: true,
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-component-update',
      '--disable-background-networking',
      '--disable-sync',
      '--metrics-recording-only',
      '--mute-audio',
    ],
  });

  const { extensionId, sw } = await resolveExtension(context, { timeout });
  return { context, extensionId, sw, userDataDir: dir, ownsUserDataDir: !userDataDir };
}

/**
 * 等待 service worker 启动并解析扩展 ID；若 SW 未启动，回退到扩展页面 URL。
 * @param {import('playwright-core').BrowserContext} context
 */
export async function resolveExtension(context, { timeout = 20000 } = {}) {
  let sw = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
  if (!sw) {
    try {
      sw = await context.waitForEvent('serviceworker', {
        timeout,
        predicate: (w) => w.url().startsWith('chrome-extension://'),
      });
    } catch {
      sw = null;
    }
  }
  let extensionId = sw ? new URL(sw.url()).host : null;
  if (!extensionId) {
    const deadline = Date.now() + Math.min(timeout, 5000);
    while (Date.now() < deadline) {
      const page = context.pages().find((p) => p.url().startsWith('chrome-extension://'));
      if (page) {
        extensionId = new URL(page.url()).host;
        break;
      }
      await sleep(100);
    }
  }
  if (!extensionId) {
    throw new Error(
      '无法确定扩展 ID：service worker 未启动，也没有发现扩展页面。请检查 manifest.json 与 src/background.js 是否有语法/加载错误。'
    );
  }
  return { extensionId, sw };
}

export function extensionUrl(extensionId, file, query = '') {
  const q = query ? (query.startsWith('?') ? query : `?${query}`) : '';
  return `chrome-extension://${extensionId}/${file}${q}`;
}

/** 找到扩展自动打开的阅读器页面（onInstalled 的 welcome 页）。 */
export async function waitForExtensionReaderPage(context, { timeout = 10000 } = {}) {
  const match = (page) => page.url().startsWith('chrome-extension://') && page.url().includes('/reader.html');
  const existing = context.pages().find(match);
  if (existing) return existing;
  try {
    return await context.waitForEvent('page', { timeout, predicate: match });
  } catch {
    return null;
  }
}

/** 等待阅读器根节点渲染完成。 */
export async function waitForReader(page, { timeout = 20000 } = {}) {
  await page.waitForSelector('[data-testid="reader-app"]', { state: 'visible', timeout });
  // 等应用完成首屏数据加载（loading-skeleton 消失或列表/空状态出现）
  await waitFor(
    async () => {
      const ready = await page.evaluate(() => {
        const skeleton = document.querySelector('[data-testid="loading-skeleton"]');
        if (skeleton && skeleton.offsetParent !== null) return false;
        return Boolean(
          document.querySelector('[data-testid="onboarding"]') ||
            document.querySelector('[data-testid="article-item"]') ||
            document.querySelector('[data-testid="list-empty"]') ||
            document.querySelector('[data-testid="reader-empty"]')
        );
      });
      return ready;
    },
    { timeout, interval: 100, label: '阅读器首屏加载完成' }
  );
  await sleep(150);
}

/** 打开（或复用）阅读器页面。 */
export async function openReader(context, extensionId, { query = '', viewport, reuse = false } = {}) {
  let page = null;
  if (reuse) {
    page = context.pages().find((p) => p.url().includes('/reader.html'));
    if (page && !page.isClosed()) {
      await page.bringToFront();
      const url = extensionUrl(extensionId, 'reader.html', query);
      if (page.url() !== url) await page.goto(url, { waitUntil: 'domcontentloaded' });
      if (viewport) await page.setViewportSize(viewport);
      await waitForReader(page);
      return page;
    }
  }
  page = await context.newPage();
  if (viewport) await page.setViewportSize(viewport);
  await page.goto(extensionUrl(extensionId, 'reader.html', query), { waitUntil: 'domcontentloaded' });
  await waitForReader(page);
  return page;
}

/** 打开 popup 页面（直接作为普通扩展页打开，用于 E2E 验证）。 */
export async function openPopup(context, extensionId, { viewport = { width: 400, height: 640 }, query = '' } = {}) {
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  await page.goto(extensionUrl(extensionId, 'popup.html', query), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="popup"]', { state: 'visible', timeout: 15000 });
  await sleep(200);
  return page;
}

/**
 * 收集页面的 console error / pageerror / 失败请求 / 4xx-5xx 响应。
 * 返回的 entry 可传给 summarizeErrors() 汇总。
 */
export function attachErrorCollector(page, label = 'page', { ignoreConsole = [], ignoreRequestFailure = [] } = {}) {
  const entry = {
    label,
    page,
    errors: [],
    warnings: [],
    console: [],
    pageErrors: [],
    requestFailures: [],
    badResponses: [],
    ignoreConsole,
    ignoreRequestFailure,
  };
  const ignored = (text, patterns) => patterns.some((p) => (p instanceof RegExp ? p.test(text) : String(text).includes(p)));

  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    entry.console.push({ type, text });
    if (type === 'error') {
      if (ignored(text, ignoreConsole)) return;
      entry.errors.push(`[console.error] ${text}`);
    } else if (type === 'warning') {
      entry.warnings.push(text);
    }
  });
  page.on('pageerror', (error) => {
    const message = error?.stack || error?.message || String(error);
    entry.pageErrors.push(message);
    entry.errors.push(`[pageerror] ${message}`);
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    const failure = request.failure()?.errorText || 'unknown';
    if (ignored(url, ignoreRequestFailure)) return;
    entry.requestFailures.push({ url, failure, resourceType: request.resourceType() });
  });
  page.on('response', (response) => {
    const status = response.status();
    if (status >= 400) {
      const url = response.url();
      if (!url.startsWith('http://127.0.0.1') && !url.startsWith('http://localhost')) return;
      if (ignored(url, ignoreRequestFailure)) return;
      entry.badResponses.push({ url, status });
    }
  });
  return entry;
}

/**
 * 汇总错误收集器：
 *   - hardErrors：console.error + pageerror（必须为 0）
 *   - failedRequests：非 net::ERR_ABORTED 的失败请求（需人工判断；本地 mock 资源失败视为缺陷）
 */
export function summarizeErrors(entries) {
  const hardErrors = [];
  const warnings = [];
  const failedRequests = [];
  const badResponses = [];
  for (const entry of entries) {
    for (const error of entry.errors || []) hardErrors.push(`[${entry.label}] ${error}`);
    for (const warning of entry.warnings || []) warnings.push(`[${entry.label}] ${warning}`);
    for (const failure of entry.requestFailures || []) {
      if (/ERR_ABORTED/i.test(failure.failure)) continue;
      failedRequests.push(`[${entry.label}] ${failure.url} (${failure.failure})`);
    }
    for (const bad of entry.badResponses || []) badResponses.push(`[${entry.label}] HTTP ${bad.status} ${bad.url}`);
  }
  return { hardErrors, warnings, failedRequests, badResponses };
}

/** 读取扩展 IndexedDB（不主动创建数据库；库不存在时返回空集合）。 */
export async function readDb(page) {
  return page.evaluate(async (dbName) => {
    const empty = { feeds: [], articles: [], folders: [], meta: [] };
    try {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === dbName)) return empty;
    } catch {
      // indexedDB.databases 不可用时继续尝试只读打开
    }
    let db;
    try {
      db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('open failed'));
        req.onblocked = () => reject(new Error('open blocked'));
      });
    } catch {
      return empty;
    }
    const readAll = (name) =>
      new Promise((resolve) => {
        try {
          if (!db.objectStoreNames.contains(name)) return resolve([]);
          const tx = db.transaction(name, 'readonly');
          const req = tx.objectStore(name).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    const [feeds, articles, folders, meta] = await Promise.all([
      readAll('feeds'),
      readAll('articles'),
      readAll('folders'),
      readAll('meta'),
    ]);
    try {
      db.close();
    } catch {
      // ignore
    }
    return { feeds, articles, folders, meta };
  }, DB_NAME);
}

/** 读取 chrome.storage.local 中的 settings（未写入时返回 null）。 */
export async function readSettings(page) {
  return page.evaluate(async () => {
    try {
      const data = await chrome.storage.local.get('settings');
      return data?.settings || null;
    } catch {
      return null;
    }
  });
}

/** 读取当前主题状态。 */
export async function readTheme(page) {
  return page.evaluate(() => ({
    theme: document.documentElement.dataset.theme || null,
    themePref: document.documentElement.dataset.themePref || null,
    stored: (() => {
      try {
        return localStorage.getItem('sg-theme');
      } catch {
        return null;
      }
    })(),
  }));
}

/** 尝试唤醒可能被 Chrome 回收的 service worker（扩展页发一条无副作用消息）。 */
export async function wakeServiceWorker(context) {
  const page = context.pages().find((p) => p.url().startsWith('chrome-extension://') && !p.isClosed());
  if (!page) return;
  try {
    await page.evaluate(() => {
      try {
        chrome.runtime.sendMessage({ type: 'getRefreshState', payload: {} }, () => void chrome.runtime.lastError);
      } catch {
        // ignore
      }
    });
  } catch {
    // ignore
  }
  await sleep(120);
}

function extensionWorkers(context) {
  return context.serviceWorkers().filter((w) => w.url().startsWith('chrome-extension://'));
}

/** 读取扩展 action 角标文本（通过 service worker；必要时唤醒 SW 并重试）。 */
export async function getBadge(context, { timeout = 8000 } = {}) {
  return waitFor(
    async () => {
      let workers = extensionWorkers(context);
      if (!workers.length) {
        await wakeServiceWorker(context);
        workers = extensionWorkers(context);
      }
      for (const sw of workers) {
        try {
          const text = await sw.evaluate(async () => {
            if (!globalThis.chrome?.action?.getBadgeText) return '__NO_ACTION_API__';
            try {
              return await chrome.action.getBadgeText({});
            } catch {
              return await new Promise((resolve) => chrome.action.getBadgeText({}, resolve));
            }
          });
          if (text === '__NO_ACTION_API__') return null;
          return { text: String(text ?? '') };
        } catch {
          // 该 worker 可能已停止，换下一个/重试
        }
      }
      return null;
    },
    { timeout, interval: 150, label: '读取 action 角标' }
  );
}

/** 读取后台刷新定时器（chrome.alarms）状态。 */
export async function getAlarm(context, name = 'shiguang-refresh', { timeout = 8000 } = {}) {
  return waitFor(
    async () => {
      let workers = extensionWorkers(context);
      if (!workers.length) {
        await wakeServiceWorker(context);
        workers = extensionWorkers(context);
      }
      for (const sw of workers) {
        try {
          const alarm = await sw.evaluate(
            (alarmName) =>
              new Promise((resolve) => {
                if (!globalThis.chrome?.alarms?.get) return resolve('__NO_ALARMS__');
                try {
                  chrome.alarms.get(alarmName, (item) => resolve(item || null));
                } catch {
                  resolve(null);
                }
              }),
            name
          );
          if (alarm === '__NO_ALARMS__') return null;
          if (alarm) return alarm;
        } catch {
          // 换下一个 worker
        }
      }
      return null;
    },
    { timeout, interval: 200, label: `读取定时器 ${name}` }
  );
}

/** 等待指定 toast 出现，返回其文本。 */
export async function waitForToast(page, pattern, { timeout = 9000 } = {}) {
  const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  return waitFor(
    async () => {
      const texts = await page
        .locator('[data-testid="toast"]')
        .allTextContents()
        .catch(() => []);
      return texts.find((text) => regex.test(text)) || null;
    },
    { timeout, interval: 100, label: `toast 匹配 ${regex}` }
  );
}

/** 等待 toast 消失（避免旧 toast 干扰后续断言）。 */
export async function waitForToastsGone(page, { timeout = 8000 } = {}) {
  await waitFor(
    async () => {
      const count = await page.locator('[data-testid="toast"]').count();
      return count === 0;
    },
    { timeout, interval: 150, label: 'toast 自动消失' }
  );
}

/** 轮询等待 IndexedDB 满足条件。 */
export async function waitForDb(page, predicate, { timeout = 12000, interval = 150, label = 'IndexedDB 状态' } = {}) {
  return waitFor(
    async () => {
      const db = await readDb(page);
      return predicate(db) ? db : null;
    },
    { timeout, interval, label }
  );
}

/** 安全关闭上下文并清理临时 userDataDir。 */
export async function closeContext(context, userDataDir) {
  try {
    await context.close();
  } catch {
    // ignore
  }
  if (!userDataDir) return;
  const resolved = path.resolve(userDataDir);
  const tmpRoot = path.resolve(os.tmpdir());
  // 只清理我们自己在系统临时目录下创建的 profile，避免误删。
  if (!resolved.startsWith(tmpRoot) || !path.basename(resolved).startsWith('sg-e2e-')) return;
  for (let i = 0; i < 15; i += 1) {
    try {
      fs.rmSync(resolved, { recursive: true, force: true });
      return;
    } catch {
      await sleep(200);
    }
  }
}

/** 截图到 docs/screenshots/；返回文件路径。 */
export async function takeScreenshot(page, name, { fullPage = false, timeout = 20000 } = {}) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const file = path.join(SCREENSHOT_DIR, name.endsWith('.png') ? name : `${name}.png`);
  try {
    await page.evaluate(async () => {
      try {
        await document.fonts?.ready;
      } catch {
        // ignore
      }
    });
  } catch {
    // page may be closed
  }
  await sleep(300);
  await page.screenshot({ path: file, fullPage, animations: 'disabled', timeout });
  return file;
}

/** 等待页面内所有图片加载完成（或超时），用于截图前稳定画面。 */
export async function waitForImages(page, { timeout = 8000 } = {}) {
  await page
    .evaluate(async (ms) => {
      const images = [...document.querySelectorAll('img')];
      const pending = images.filter((img) => !img.complete);
      if (!pending.length) return;
      await Promise.race([
        Promise.all(
          pending.map(
            (img) =>
              new Promise((resolve) => {
                img.addEventListener('load', resolve, { once: true });
                img.addEventListener('error', resolve, { once: true });
              })
          )
        ),
        new Promise((resolve) => setTimeout(resolve, ms)),
      ]);
    }, timeout)
    .catch(() => {});
  await sleep(120);
}

/** 等待元素稳定（两个动画帧）。 */
export async function settle(page, ms = 200) {
  await page.waitForTimeout(ms);
}
