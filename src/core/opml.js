/**
 * 拾光 RSS — OPML 导入 / 导出
 *
 * parseOpml 递归读取 outline，收集带 xmlUrl 的订阅与分组名；
 * buildOpml 生成 OPML 2.0，按分组嵌套（兼容 feeds 使用 folder 字符串或
 * folderId + folders 对象两种形态）。
 */

import { XMLParser, XMLValidator } from '../../vendor/fast-xml-parser.js';
import {
  decodeEntities,
  escapeXml,
  getHostname,
  isHttpUrl,
  normalizeUrl,
  normalizeWhitespace,
} from './utils.js';

/** OPML 解析错误（中文错误信息）。 */
export class OpmlParseError extends Error {
  constructor(message, code = 'OPML_PARSE_ERROR') {
    super(message);
    this.name = 'OpmlParseError';
    this.code = code;
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function pick(node, names) {
  if (!isObject(node)) return undefined;
  const wanted = names.map((name) => name.toLowerCase());
  for (const key of Object.keys(node)) {
    if (key.startsWith('@_')) continue;
    if (wanted.includes(key.toLowerCase())) return node[key];
  }
  return undefined;
}

function getAttr(node, names) {
  if (!isObject(node)) return '';
  const keys = Object.keys(node).filter((key) => key.startsWith('@_'));
  for (const name of names) {
    const wanted = name.toLowerCase();
    for (const key of keys) {
      if (key.slice(2).toLowerCase() === wanted) {
        const value = node[key];
        return value == null ? '' : String(value);
      }
    }
  }
  return '';
}

function nodeText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => nodeText(item)).filter(Boolean).join(' ');
  if (isObject(value)) {
    const parts = [];
    if ('#text' in value) parts.push(nodeText(value['#text']));
    if ('#cdata' in value) parts.push(nodeText(value['#cdata']));
    for (const key of Object.keys(value)) {
      if (key === '#text' || key === '#cdata' || key.startsWith('@_')) continue;
      const text = nodeText(value[key]);
      if (text) parts.push(text);
    }
    return parts.join(' ');
  }
  return '';
}

function cleanAttr(value) {
  return normalizeWhitespace(decodeEntities(String(value ?? '')));
}

function createXmlParser() {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    htmlEntities: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
    allowBooleanAttributes: true,
    removeNSPrefix: false,
  });
}

function detectOpmlRoot(doc) {
  if (!isObject(doc)) return null;
  const keys = Object.keys(doc).filter((key) => !key.startsWith('@_') && key !== '#text' && !key.startsWith('?'));
  for (const key of keys) {
    const idx = key.indexOf(':');
    const local = (idx === -1 ? key : key.slice(idx + 1)).toLowerCase();
    if (local === 'opml') return doc[key];
    if (local === 'body') return { body: doc[key] };
  }
  return null;
}

/**
 * 解析 OPML 文本。
 *
 * @param {string} xml
 * @returns {{ title: string, feeds: Array<{title:string,url:string,siteUrl:string,folder:string}>, folders: string[] }}
 * @throws {OpmlParseError} 无效 XML / 非 OPML 时抛出中文错误
 */
export function parseOpml(xml) {
  const raw = xml == null ? '' : String(xml);
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new OpmlParseError('OPML 解析失败：内容为空', 'EMPTY');
  }
  const validation = XMLValidator.validate(trimmed);
  if (validation !== true) {
    const err = validation?.err || {};
    const where = err.line ? `（第 ${err.line} 行）` : '';
    throw new OpmlParseError(`OPML 解析失败：XML 格式不正确${err.msg ? `（${err.msg}）` : ''}${where}`, 'OPML_PARSE_ERROR');
  }
  let doc;
  try {
    doc = createXmlParser().parse(trimmed);
  } catch (error) {
    throw new OpmlParseError(`OPML 解析失败：${error?.message || 'XML 格式不正确'}`, 'OPML_PARSE_ERROR');
  }
  const root = detectOpmlRoot(doc);
  if (!isObject(root)) {
    throw new OpmlParseError('OPML 解析失败：不是有效的 OPML 文件（缺少 <opml> 根节点）', 'NOT_OPML');
  }

  const headNode = pick(root, ['head']);
  const head = Array.isArray(headNode) ? headNode[0] : headNode;
  let title = '';
  if (isObject(head)) {
    const titleNode = pick(head, ['title']);
    title = normalizeWhitespace(decodeEntities(nodeText(titleNode)));
  }

  let bodyNode = pick(root, ['body']);
  if (Array.isArray(bodyNode)) bodyNode = bodyNode[0];
  let topOutlines = [];
  if (isObject(bodyNode)) {
    topOutlines = asArray(pick(bodyNode, ['outline']));
  } else if (!bodyNode) {
    // 容错：少数导出省略 <body>，直接把 outline 放在 <opml> 下。
    topOutlines = asArray(pick(root, ['outline']));
  }

  const feeds = [];
  const seenUrls = new Set();
  const folders = [];
  const seenFolders = new Set();

  function addFolder(name) {
    if (!name || seenFolders.has(name)) return;
    seenFolders.add(name);
    folders.push(name);
  }

  function walk(node, currentFolder) {
    if (Array.isArray(node)) {
      for (const child of node) walk(child, currentFolder);
      return;
    }
    if (!isObject(node)) return;

    const xmlUrlRaw = getAttr(node, ['xmlUrl', 'xmlurl', 'xmlURL', 'xmlurl']);
    const children = asArray(pick(node, ['outline']));

    if (xmlUrlRaw) {
      // 订阅节点
      const xmlUrl = decodeEntities(xmlUrlRaw).trim();
      const normalized = isHttpUrl(xmlUrl) ? normalizeUrl(xmlUrl) : '';
      if (normalized && !seenUrls.has(normalized)) {
        seenUrls.add(normalized);
        const htmlUrlRaw = decodeEntities(getAttr(node, ['htmlUrl', 'htmlurl', 'htmlURL'])).trim();
        let siteUrl = '';
        if (htmlUrlRaw) {
          siteUrl = normalizeUrl(htmlUrlRaw, normalized) || '';
        }
        const feedTitle = cleanAttr(getAttr(node, ['text', 'title'])) || getHostname(normalized) || normalized;
        feeds.push({
          title: feedTitle,
          url: normalized,
          siteUrl,
          folder: currentFolder || '',
        });
      }
      // 订阅节点理论上没有子 outline；若有，保持当前分组继续处理。
      for (const child of children) walk(child, currentFolder);
      return;
    }

    // 非订阅节点 = 分组（folder 取最近一层非订阅 outline 的 text/title）
    const folderName = cleanAttr(getAttr(node, ['text', 'title']));
    if (folderName) addFolder(folderName);
    const nextFolder = folderName || currentFolder;
    for (const child of children) walk(child, nextFolder);
  }

  for (const outline of topOutlines) walk(outline, '');

  return { title, feeds, folders };
}

/**
 * 生成 OPML 2.0 文本。
 *
 * 兼容两种入参形态：
 *  - feeds: [{ title, url, siteUrl, folder }] + folders: ['科技', ...]
 *  - feeds: [{ id, title, url, siteUrl, folderId }] + folders: [{ id, name, order }]
 *
 * 未知 folderId 归入未分组；folders 中的空分组也会输出（保证往返不丢分组）。
 *
 * @param {{ feeds?: Array, folders?: Array, title?: string }} [options]
 * @returns {string}
 */
export function buildOpml({ feeds = [], folders = [], title = '拾光 RSS 订阅' } = {}) {
  const folderRecords = [];
  const folderIdToName = new Map();
  const folderNameSet = new Set();

  asArray(folders).forEach((entry, index) => {
    if (typeof entry === 'string') {
      const name = cleanAttr(entry);
      if (!name) return;
      folderRecords.push({ id: null, name, order: index, index });
      folderNameSet.add(name);
    } else if (isObject(entry)) {
      const name = cleanAttr(entry.name ?? entry.title ?? entry.text ?? '');
      if (!name) return;
      const id = entry.id != null ? String(entry.id) : null;
      const orderNum = Number(entry.order);
      const order = Number.isFinite(orderNum) ? orderNum : index;
      folderRecords.push({ id, name, order, index });
      folderNameSet.add(name);
      if (id != null) folderIdToName.set(id, name);
    }
  });
  folderRecords.sort((a, b) => (a.order - b.order) || (a.index - b.index));

  const orderedNames = [];
  const nameSeen = new Set();
  const ensureFolder = (name) => {
    if (!name || nameSeen.has(name)) return;
    nameSeen.add(name);
    orderedNames.push(name);
  };
  for (const record of folderRecords) ensureFolder(record.name);

  const feedsByFolder = new Map();
  const ungrouped = [];

  asArray(feeds).forEach((feed) => {
    if (!isObject(feed)) return;
    const rawUrl = typeof feed.url === 'string' ? feed.url.trim() : '';
    if (!rawUrl || !isHttpUrl(rawUrl)) return;
    const url = normalizeUrl(rawUrl) || rawUrl;
    const rawSite = typeof feed.siteUrl === 'string' ? feed.siteUrl.trim() : '';
    let siteUrl = '';
    if (rawSite) {
      siteUrl = isHttpUrl(rawSite) ? normalizeUrl(rawSite) : (normalizeUrl(rawSite, url) || '');
    }
    const feedTitle = cleanAttr(feed.title) || getHostname(siteUrl || url) || url;
    const record = { title: feedTitle, url, siteUrl };

    // 分组解析：优先 folderId -> folders.id；未知 folderId 归入未分组。
    let folderName = '';
    const hasFolderId = feed.folderId != null && feed.folderId !== '';
    if (hasFolderId) {
      const key = String(feed.folderId);
      if (folderIdToName.has(key)) folderName = folderIdToName.get(key);
      else if (folderNameSet.has(key)) folderName = key; // 兼容 folders 为字符串数组、folderId 直接是分组名
      else folderName = '';
    } else if (typeof feed.folder === 'string') {
      folderName = cleanAttr(feed.folder);
    }

    if (folderName) {
      ensureFolder(folderName);
      if (!feedsByFolder.has(folderName)) feedsByFolder.set(folderName, []);
      feedsByFolder.get(folderName).push(record);
    } else {
      ungrouped.push(record);
    }
  });

  const feedLine = (feed, indent) => {
    const attrs = [
      'type="rss"',
      `text="${escapeXml(feed.title)}"`,
      `title="${escapeXml(feed.title)}"`,
      `xmlUrl="${escapeXml(feed.url)}"`,
    ];
    if (feed.siteUrl) attrs.push(`htmlUrl="${escapeXml(feed.siteUrl)}"`);
    return `${indent}<outline ${attrs.join(' ')}/>`;
  };

  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<opml version="2.0">');
  lines.push('  <head>');
  lines.push(`    <title>${escapeXml(cleanAttr(title) || '拾光 RSS 订阅')}</title>`);
  lines.push(`    <dateCreated>${escapeXml(new Date().toUTCString())}</dateCreated>`);
  lines.push('  </head>');
  lines.push('  <body>');
  for (const name of orderedNames) {
    const groupFeeds = feedsByFolder.get(name) || [];
    lines.push(`    <outline text="${escapeXml(name)}" title="${escapeXml(name)}">`);
    for (const feed of groupFeeds) lines.push(feedLine(feed, '      '));
    lines.push('    </outline>');
  }
  for (const feed of ungrouped) lines.push(feedLine(feed, '    '));
  lines.push('  </body>');
  lines.push('</opml>');
  return `${lines.join('\n')}\n`;
}

export default { parseOpml, buildOpml };
