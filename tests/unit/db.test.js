import 'fake-indexeddb/auto';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { READ_LATER_FEED_ID } from '../../src/core/constants.js';
import {
  bulkUpdateArticles,
  clearAllData,
  deleteArticles,
  deleteFeed,
  deleteFolder,
  getArticle,
  getArticleCount,
  getArticlesByFeed,
  getArticlesByIds,
  getAllArticles,
  getFeed,
  getFeeds,
  getFolder,
  getFolders,
  getMeta,
  getStarredCount,
  getUnreadCount,
  putArticle,
  putArticles,
  resetDatabase,
  saveFeed,
  saveFeedWithArticles,
  saveFolder,
  setMeta,
  updateArticle,
  updateFeed,
  updateFolder,
} from '../../src/core/db.js';

function makeFeed(id, overrides = {}) {
  return {
    id,
    url: `https://example.com/${id}.xml`,
    title: `订阅 ${id}`,
    siteUrl: 'https://example.com',
    description: '',
    icon: '',
    folderId: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastFetchedAt: 0,
    lastError: '',
    etag: '',
    lastModified: '',
    itemCount: 0,
    ...overrides,
  };
}

function makeArticle(id, feedId, overrides = {}) {
  return {
    id,
    feedId,
    guid: id,
    title: `文章 ${id}`,
    link: `https://example.com/${id}`,
    author: '',
    summary: '摘要',
    contentHtml: '<p>正文</p>',
    contentText: '正文',
    publishedAt: 1000,
    fetchedAt: 1000,
    image: '',
    categories: [],
    readingTime: 1,
    read: 0,
    starred: 0,
    readAt: 0,
    ...overrides,
  };
}

beforeEach(async () => {
  await resetDatabase();
});

after(async () => {
  await resetDatabase();
});

test('订阅源 CRUD 与更新', async () => {
  assert.deepEqual(await getFeeds(), []);
  await saveFeed(makeFeed('f_1'));
  await saveFeed(makeFeed('f_2', { createdAt: 2000 }));
  assert.deepEqual((await getFeeds()).map((feed) => feed.id), ['f_1', 'f_2']);
  assert.equal((await getFeed('f_1')).title, '订阅 f_1');

  const updated = await updateFeed('f_1', { title: '新名字', folderId: 'folder_1' });
  assert.equal(updated.title, '新名字');
  assert.equal(updated.folderId, 'folder_1');
  assert.equal((await getFeed('f_1')).title, '新名字');

  await assert.rejects(() => updateFeed('f_missing', { title: 'x' }), /不存在/);
});

test('saveFeedWithArticles 原子写入订阅与文章，deleteFeed 级联删除', async () => {
  await saveFeedWithArticles(makeFeed('f_1'), [
    makeArticle('a_1', 'f_1'),
    makeArticle('a_2', 'f_1'),
    makeArticle('a_3', 'f_1'),
  ]);
  await saveFeedWithArticles(makeFeed('f_2'), [makeArticle('a_4', 'f_2')]);

  assert.equal(await getArticleCount(), 4);
  assert.equal((await getFeed('f_1')).id, 'f_1');
  assert.deepEqual((await getArticlesByFeed('f_1')).map((a) => a.id).sort(), ['a_1', 'a_2', 'a_3']);

  const result = await deleteFeed('f_1');
  assert.equal(result.deletedArticles, 3);
  assert.equal(await getFeed('f_1'), undefined);
  assert.equal(await getArticle('a_1'), undefined);
  assert.equal(await getArticleCount(), 1);
  assert.equal((await getFeed('f_2')).id, 'f_2');
});

test('分组 CRUD；删除分组后订阅移入未分组', async () => {
  await saveFolder({ id: 'folder_1', name: '科技', order: 1, createdAt: 1 });
  await saveFolder({ id: 'folder_2', name: '设计', order: 2, createdAt: 2 });
  await saveFeed(makeFeed('f_1', { folderId: 'folder_1' }));
  await saveFeed(makeFeed('f_2', { folderId: 'folder_2' }));
  await saveFeed(makeFeed('f_3', { folderId: null }));

  assert.deepEqual((await getFolders()).map((folder) => folder.id), ['folder_1', 'folder_2']);
  assert.equal((await getFolder('folder_1')).name, '科技');
  const renamed = await updateFolder('folder_1', { name: '技术' });
  assert.equal(renamed.name, '技术');

  const result = await deleteFolder('folder_1');
  assert.equal(result.movedFeeds, 1);
  assert.equal(await getFolder('folder_1'), undefined);
  assert.equal((await getFeed('f_1')).folderId, null);
  assert.equal((await getFeed('f_2')).folderId, 'folder_2');
  assert.equal((await getFeeds()).length, 3);
});

test('删除分组时，稍后阅读中保存到该分组的文章移入未分组且文章保留', async () => {
  await saveFolder({ id: 'folder_later', name: '稍后读', order: 1, createdAt: 1 });
  await putArticle({
    id: 'saved_1',
    feedId: READ_LATER_FEED_ID,
    title: '保存到分组的网页',
    link: 'https://example.com/a',
    savedFolderId: 'folder_later',
    publishedAt: 10,
    read: 0,
    starred: 0,
  });
  await putArticle({
    id: 'saved_2',
    feedId: READ_LATER_FEED_ID,
    title: '未分组的网页',
    link: 'https://example.com/b',
    savedFolderId: null,
    publishedAt: 20,
    read: 0,
    starred: 0,
  });
  await putArticle({
    id: 'normal_1',
    feedId: 'f_normal',
    title: '普通文章',
    link: 'https://example.com/c',
    publishedAt: 30,
    read: 0,
    starred: 0,
  });

  const result = await deleteFolder('folder_later');
  assert.equal(result.movedFeeds, 0);
  assert.equal(result.movedLater, 1);
  assert.equal(await getFolder('folder_later'), undefined);
  assert.equal((await getArticle('saved_1')).savedFolderId, null);
  assert.equal((await getArticle('saved_2')).savedFolderId, null);
  assert.equal((await getArticle('normal_1')).savedFolderId, undefined);
  assert.equal((await getAllArticles()).length, 3);
});

test('文章读取、更新、批量更新与计数索引', async () => {
  await saveFeedWithArticles(makeFeed('f_1'), [
    makeArticle('a_1', 'f_1', { read: 0, starred: 0 }),
    makeArticle('a_2', 'f_1', { read: 0, starred: 1 }),
    makeArticle('a_3', 'f_1', { read: 1, starred: 0 }),
  ]);

  assert.equal(await getUnreadCount(), 2);
  assert.equal(await getStarredCount(), 1);
  assert.equal(await getArticleCount(), 3);
  assert.deepEqual((await getArticlesByIds(['a_2', 'a_missing', 'a_1'])).map((a) => a.id), ['a_2', 'a_1']);

  const marked = await updateArticle('a_1', { read: 1, readAt: 5000, starred: 1 });
  assert.equal(marked.read, 1);
  assert.equal(marked.starred, 1);
  assert.equal(marked.readAt, 5000);
  assert.equal((await getArticle('a_1')).read, 1);
  assert.equal(await getUnreadCount(), 1);
  assert.equal(await getStarredCount(), 2);

  await assert.rejects(() => updateArticle('missing', { read: 1 }), /不存在/);

  const updatedCount = await bulkUpdateArticles(['a_2', 'a_3', 'a_missing'], { read: 1, readAt: 7000 });
  assert.equal(updatedCount, 2);
  assert.equal(await getUnreadCount(), 0);
  assert.equal((await getArticle('a_2')).read, 1);
  assert.equal((await getArticle('a_2')).readAt, 7000);

  // 恢复未读
  await bulkUpdateArticles(['a_1', 'a_2'], { read: 0, readAt: 0 });
  assert.equal(await getUnreadCount(), 2);

  // 收藏状态不受已读更新影响
  assert.equal((await getArticle('a_2')).starred, 1);

  await deleteArticles(['a_1', 'a_3']);
  assert.equal(await getArticleCount(), 1);
  assert.deepEqual((await getAllArticles()).map((a) => a.id), ['a_2']);
});

test('putArticle / putArticles 写入与覆盖', async () => {
  await putArticle(makeArticle('a_1', 'f_1'));
  await putArticles([makeArticle('a_2', 'f_1'), makeArticle('a_3', 'f_1')]);
  assert.equal(await getArticleCount(), 3);
  await putArticle(makeArticle('a_1', 'f_1', { title: '更新后的标题' }));
  assert.equal((await getArticle('a_1')).title, '更新后的标题');
  assert.equal(await getArticleCount(), 3);
});

test('meta 读写与 clearAllData', async () => {
  assert.equal(await getMeta('lastRefreshAt'), undefined);
  await setMeta('lastRefreshAt', 12345);
  await setMeta('lastRefreshSummary', { added: 2 });
  assert.equal(await getMeta('lastRefreshAt'), 12345);
  assert.deepEqual(await getMeta('lastRefreshSummary'), { added: 2 });

  await saveFeedWithArticles(makeFeed('f_1'), [makeArticle('a_1', 'f_1')]);
  await saveFolder({ id: 'folder_1', name: '科技', order: 1, createdAt: 1 });
  await clearAllData();
  assert.deepEqual(await getFeeds(), []);
  assert.deepEqual(await getFolders(), []);
  assert.deepEqual(await getAllArticles(), []);
  assert.equal(await getMeta('lastRefreshAt'), undefined);
});
