/**
 * 拾光 RSS — 界面截图脚本（`npm run screenshots`）
 *
 * 启动本地 mock 媒体库 + 真实 Chromium 145，加载扩展根目录，按真实使用流程
 * 生成 docs/screenshots/ 下的界面截图。所有内容均为本地 mock 数据，不访问外网。
 *
 * 运行需要能 spawn Chromium（danger-full-access）；受限沙箱会报 spawn EPERM。
 */
import fs from 'node:fs';
import path from 'node:path';

import { startMockServer } from './mock-server.mjs';
import {
  ROOT,
  SCREENSHOT_DIR,
  closeContext,
  launchExtension,
  openPopup,
  openReader,
  sleep,
  takeScreenshot,
  waitFor,
  waitForExtensionReaderPage,
  waitForImages,
  waitForReader,
} from './harness.mjs';

const SHOT_DIR = SCREENSHOT_DIR || path.join(ROOT, 'docs', 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

/** 在扩展页面上下文里写入演示数据（分组、5 个订阅、已读/收藏状态）。 */
async function seedDemoData(page, baseUrl) {
  return page.evaluate(async (base) => {
    const db = await import('./src/core/db.js');
    const send = (type, payload = {}) =>
      new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ type, payload }, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!response || response.ok !== true) {
            reject(new Error(response?.error || '后台请求失败'));
            return;
          }
          resolve(response.data);
        });
      });

    const now = Date.now();
    await db.clearAllData();
    const folders = [
      { id: 'folder_tech', name: '科技', order: 1, createdAt: now },
      { id: 'folder_read', name: '阅读', order: 2, createdAt: now },
    ];
    for (const folder of folders) await db.saveFolder(folder);

    const subscriptions = [
      { url: `${base}/feeds/weekly.xml`, folderId: 'folder_tech' },
      { url: `${base}/feeds/design.atom`, folderId: 'folder_tech' },
      { url: `${base}/feeds/notes.rdf`, folderId: 'folder_read' },
      { url: `${base}/feeds/letters.json`, folderId: 'folder_read' },
      { url: `${base}/feeds/dynamic.xml`, folderId: null },
    ];
    for (const sub of subscriptions) {
      const result = await send('addFeed', { url: sub.url, folderId: sub.folderId });
      if (result?.needsChoice) throw new Error('演示订阅源不应返回候选列表');
    }

    const articles = await db.getAllArticles();
    const byTitle = (part) => articles.find((article) => String(article.title || '').includes(part));
    // 留几篇已读，让列表呈现未读 / 已读的层次
    const readTitles = [
      '日常之物：为什么我们会被一只杯子打动',
      '第四封：年末，给自己写一封总结',
      '微交互的分寸：140ms 的礼貌',
      '独处的笔记：与自己好好吃一顿饭',
    ];
    for (const part of readTitles) {
      const article = byTitle(part);
      if (article) await db.updateArticle(article.id, { read: 1, readAt: now - 2 * 60 * 60 * 1000 });
    }
    // 两篇收藏
    for (const part of ['The Quiet Interface', '慢读：把注意力还给自己']) {
      const article = byTitle(part);
      if (article) await db.updateArticle(article.id, { starred: 1 });
    }
    await send('syncBadge');
    return { feeds: (await db.getFeeds()).length, articles: (await db.getAllArticles()).length };
  }, baseUrl);
}

async function closeModal(page, closeTestId, modalTestId) {
  const close = page.locator(`[data-testid="${closeTestId}"]`).first();
  if (await close.isVisible().catch(() => false)) {
    await close.click();
  } else {
    await page.keyboard.press('Escape');
  }
  await page.locator(`[data-testid="${modalTestId}"]`).first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  await sleep(220);
}

async function main() {
  const startedAt = Date.now();
  const shots = [];
  let server = null;
  let session = null;

  try {
    server = await startMockServer({ quiet: true });
    session = await launchExtension({ headless: true, viewport: { width: 1440, height: 900 } });
    const { context, extensionId, userDataDir } = session;

    // ── 1. 首次安装欢迎页 ────────────────────────────────────────────────
    let page = await waitForExtensionReaderPage(context, { timeout: 12000 });
    if (!page) {
      page = await openReader(context, extensionId, { viewport: { width: 1440, height: 900 } });
    } else {
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitForReader(page);
    }
    await page.bringToFront();
    await waitFor(async () => page.locator('[data-testid="onboarding"]').first().isVisible(), {
      timeout: 12000,
      label: '欢迎页 onboarding 可见',
    });
    await sleep(500);
    await waitForImages(page);
    shots.push(await takeScreenshot(page, '01-onboarding.png', { timeout: 30000 }));

    // ── 2. 写入演示数据后重新加载 ────────────────────────────────────────
    const seeded = await seedDemoData(page, server.url);
    console.log(`已写入演示数据：${seeded.feeds} 个订阅 / ${seeded.articles} 篇文章`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForReader(page);
    await page.bringToFront();

    // ── 3. 浅色阅读界面：选中《把世界，收进一个安静的角落》，等待自动全文 ──
    await page.locator('[data-testid="nav-all"]').first().click();
    await page.locator('[data-testid="article-item"]').filter({ hasText: '把世界，收进一个安静的角落' }).first().click();
    await waitFor(
      async () => (await page.locator('[data-testid="article-title"]').first().innerText()).includes('把世界，收进一个安静的角落'),
      { timeout: 12000, label: '阅读区显示演示文章' },
    );
    await waitFor(
      async () => {
        const text = await page.locator('[data-testid="fulltext-btn"]').first().innerText().catch(() => '');
        return text.includes('查看摘要');
      },
      { timeout: 15000, label: '自动提取全文完成' },
    ).catch(() => {});
    await waitFor(
      async () => (await page.locator('[data-testid="article-content"] img').count()) >= 1,
      { timeout: 12000, label: '正文图片出现' },
    ).catch(() => {});
    await waitForImages(page);
    await sleep(700);
    shots.push(await takeScreenshot(page, '02-reader-light.png', { timeout: 30000 }));

    // ── 3b. 深色阅读界面（同一篇文章） ────────────────────────────────────
    await page.locator('[data-testid="theme-toggle"]').first().click(); // system -> dark
    await waitFor(
      async () => page.evaluate(() => document.documentElement.dataset.theme === 'dark'),
      { timeout: 6000, label: '切换到深色主题' },
    );
    await waitForImages(page);
    await sleep(700);
    shots.push(await takeScreenshot(page, '03-reader-dark.png', { timeout: 30000 }));
    await page.locator('[data-testid="theme-toggle"]').first().click(); // dark -> light
    await waitFor(
      async () => page.evaluate(() => document.documentElement.dataset.theme === 'light'),
      { timeout: 6000, label: '切回浅色主题' },
    );
    await sleep(300);

    // ── 3c. 代码块语法高亮（highlight.js + 语言标签） ─────────────────────
    await page.locator('[data-testid="article-item"]').filter({ hasText: '为思考而生的工具' }).first().click();
    await waitFor(
      async () => (await page.locator('[data-testid="article-title"]').first().innerText()).includes('为思考而生的工具'),
      { timeout: 12000, label: '阅读区显示代码示例文章' },
    );
    await waitFor(
      async () => {
        const hasHljs = (await page.locator('[data-testid="article-content"] pre code.hljs').count()) >= 1;
        const hasKeyword = (await page.locator('[data-testid="article-content"] pre .hljs-keyword').count()) >= 1;
        return hasHljs && hasKeyword;
      },
      { timeout: 12000, label: '代码块语法高亮完成' },
    );
    await page.locator('[data-testid="article-content"] pre').first().scrollIntoViewIfNeeded();
    await sleep(600);
    shots.push(await takeScreenshot(page, '09-code-highlight.png', { timeout: 30000 }));

    // ── 4. 添加订阅弹窗：多候选发现页 ────────────────────────────────────
    await page.locator('[data-testid="add-feed-btn"]').first().click();
    await page.locator('[data-testid="add-feed-modal"]').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('[data-testid="feed-url-input"]').first().fill(`${server.url}/discover/`);
    await page.locator('[data-testid="probe-feed-btn"]').first().click();
    await waitFor(async () => (await page.locator('[data-testid="candidate-item"]').count()) >= 2, {
      timeout: 12000,
      label: '添加弹窗显示候选源',
    });
    await sleep(500);
    shots.push(await takeScreenshot(page, '04-add-feed-modal.png', { timeout: 30000 }));
    await closeModal(page, 'add-feed-close', 'add-feed-modal');

    // ── 5. 管理订阅弹窗 ──────────────────────────────────────────────────
    await page.locator('[data-testid="manage-feeds-btn"]').first().click();
    await page.locator('[data-testid="manage-feeds-modal"]').first().waitFor({ state: 'visible', timeout: 8000 });
    await waitFor(async () => (await page.locator('[data-testid="manage-feed-row"]').count()) === 5, {
      timeout: 8000,
      label: '管理弹窗列出 5 个订阅',
    });
    await sleep(500);
    shots.push(await takeScreenshot(page, '05-manage-feeds.png', { timeout: 30000 }));
    await closeModal(page, 'manage-modal-close', 'manage-feeds-modal');

    // ── 6. 设置弹窗 ──────────────────────────────────────────────────────
    await page.locator('[data-testid="settings-btn"]').first().click();
    await page.locator('[data-testid="settings-modal"]').first().waitFor({ state: 'visible', timeout: 8000 });
    await sleep(500);
    shots.push(await takeScreenshot(page, '06-settings.png', { timeout: 30000 }));
    await closeModal(page, 'settings-close', 'settings-modal');

    // ── 7. 弹窗（popup）：模拟停留在文章网页，选择分组加入稍后阅读并缓存正文 ──
    const laterArticle = {
      url: `${server.url}/articles/notes-on-solitude`,
      title: '独处的笔记：与自己好好吃一顿饭',
    };
    const popup = await openPopup(context, extensionId, { viewport: { width: 380, height: 600 } });
    await waitFor(async () => (await popup.locator('[data-testid="popup-article-item"]').count()) >= 3, {
      timeout: 10000,
      label: 'popup 最近未读加载',
    });
    // 以普通页面方式打开 popup 时活动标签是扩展页；这里模拟真实场景中“当前停留在文章网页”
    await popup.evaluate((target) => {
      chrome.tabs.query = async () => [{ id: 4242, url: target.url, title: target.title }];
      window.dispatchEvent(new Event('focus'));
    }, laterArticle);
    await waitFor(
      async () => {
        const title = await popup.locator('[data-testid="popup-later-page-title"]').first().innerText().catch(() => '');
        const state = await popup.locator('[data-testid="popup-later-card"]').first().getAttribute('data-state');
        return title.includes('独处的笔记') && state === 'ready';
      },
      { timeout: 12000, label: 'popup 识别当前文章网页' },
    );
    await popup.locator('[data-testid="popup-later-folder"]').first().selectOption('folder_read');
    await popup.locator('[data-testid="popup-later-add-btn"]').first().click();
    await waitFor(
      async () => {
        const state = await popup.locator('[data-testid="popup-later-card"]').first().getAttribute('data-state');
        const hint = await popup.locator('[data-testid="popup-later-hint"]').first().innerText().catch(() => '');
        return state === 'saved' && hint.includes('正文已缓存');
      },
      { timeout: 25000, label: 'popup 加入稍后阅读并缓存正文' },
    );
    await waitForImages(popup);
    await sleep(600);
    const popupFile = path.join(SHOT_DIR, '07-popup.png');
    await popup.locator('[data-testid="popup"]').first().screenshot({ path: popupFile, animations: 'disabled', timeout: 30000 });
    shots.push(popupFile);
    await popup.close();
    await page.bringToFront();

    // ── 8. 稍后阅读视图：按分组保存的文章、正文快照与移除按钮 ─────────────
    await waitFor(
      async () => {
        const count = await page.locator('[data-testid="nav-read-later"]').first().innerText().catch(() => '');
        return /1/.test(count);
      },
      { timeout: 10000, label: '阅读器稍后阅读计数更新为 1' },
    );
    await page.locator('[data-testid="nav-read-later"]').first().click();
    await waitFor(
      async () => (await page.locator('[data-testid="list-title"]').first().innerText()).includes('稍后阅读'),
      { timeout: 8000, label: '进入稍后阅读视图' },
    );
    await waitFor(async () => (await page.locator('[data-testid="article-item"]').count()) === 1, {
      timeout: 8000,
      label: '稍后阅读列表显示 1 篇',
    });
    await page.locator('[data-testid="article-item"]').first().click();
    await waitFor(
      async () => (await page.locator('[data-testid="article-title"]').first().innerText()).includes('独处'),
      { timeout: 12000, label: '阅读区显示稍后阅读文章' },
    );
    await waitFor(
      async () => {
        const text = await page.locator('[data-testid="article-content"]').first().innerText().catch(() => '');
        return text.includes('独处的能力不是天生的');
      },
      { timeout: 12000, label: '稍后阅读文章正文快照渲染' },
    );
    await waitForImages(page);
    await sleep(700);
    shots.push(await takeScreenshot(page, '10-read-later.png', { timeout: 30000 }));

    // ── 9. 窄屏阅读态 ────────────────────────────────────────────────────
    const mobile = await openReader(context, extensionId, { viewport: { width: 390, height: 844 } });
    await waitForReader(mobile);
    await mobile.locator('[data-testid="nav-all"]').first().click().catch(() => {});
    const firstItem = mobile.locator('[data-testid="article-item"]').first();
    await firstItem.waitFor({ state: 'visible', timeout: 10000 });
    await firstItem.click();
    await waitFor(
      async () =>
        mobile.evaluate(() => {
          const app = document.getElementById('app');
          if (!app || !app.classList.contains('is-reading')) return false;
          const rect = document.querySelector('[data-testid="reader-pane"]')?.getBoundingClientRect();
          return Boolean(rect && rect.x <= 1 && Math.abs(rect.width - 390) <= 1);
        }),
      { timeout: 6000, label: '窄屏进入全屏阅读' },
    );
    await waitForImages(mobile);
    await sleep(700);
    shots.push(await takeScreenshot(mobile, '08-mobile.png', { timeout: 30000 }));
    await mobile.close();

    // 总结
    const duration = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`\n已生成 ${shots.length} 张截图（${duration}s）：`);
    for (const file of shots) {
      let size = 0;
      try {
        size = fs.statSync(file).size;
      } catch {
        // 忽略
      }
      console.log(`  - ${path.relative(ROOT, file)}（${(size / 1024).toFixed(0)} KB）`);
    }
  } catch (error) {
    console.error('\n截图生成失败：', error?.stack || error);
    process.exitCode = 1;
  } finally {
    if (session) {
      try {
        await closeContext(session.context, session.userDataDir);
      } catch {
        // 忽略清理失败
      }
    }
    if (server) {
      try {
        await server.close();
      } catch {
        // 忽略清理失败
      }
    }
  }
}

await main();
