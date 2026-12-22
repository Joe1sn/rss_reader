/**
 * 拾光 RSS — 订阅源解析
 *
 * 支持：
 *  - RSS 2.0（channel / item / content:encoded / enclosure / media:* / itunes:* / dc:*）
 *  - Atom 1.0（feed / entry / link / content / summary / author）
 *  - RDF / RSS 1.0（rdf:RDF + channel + item + dc:date + content:encoded）
 *  - JSON Feed 1.0 / 1.1
 *
 * 不负责网络请求；仅做文本解析与规范化。
 */

import { XMLParser, XMLValidator } from '../../vendor/fast-xml-parser.js';
import { MAX_ITEMS_PER_FETCH } from './constants.js';
import {
  decodeEntities,
  escapeHtml,
  getHostname,
  isHttpUrl,
  normalizeUrl,
  normalizeWhitespace,
  resolveUrl,
  stripHtml,
  truncate,
} from './utils.js';

const SUMMARY_MAX = 300;
const CONTENT_TEXT_MAX = 20000;
const MAX_ITEMS = MAX_ITEMS_PER_FETCH;
const JSON_FEED_VERSION_RE = /^https?:\/\/jsonfeed\.org\/version\//i;
const NOT_FEED_MESSAGE = '返回的内容不是有效的 RSS / Atom 订阅源';

/** 订阅源解析错误。 */
export class FeedParseError extends Error {
  constructor(message, code = 'FEED_PARSE_ERROR') {
    super(message);
    this.name = 'FeedParseError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/** 精确（大小写不敏感）查找子节点。 */
function pick(node, names) {
  if (!isObject(node)) return undefined;
  const wanted = names.map((name) => name.toLowerCase());
  for (const key of Object.keys(node)) {
    if (key.startsWith('@_')) continue;
    if (wanted.includes(key.toLowerCase())) return node[key];
  }
  return undefined;
}

/**
 * 按命名空间前缀查找子节点。
 * 例如 pickLocal(item, 'encoded', { prefixes: ['content'], bare: true }) 匹配
 * content:encoded / content:encoded / encoded。
 */
function pickLocal(node, local, { prefixes = [], bare = false } = {}) {
  if (!isObject(node)) return undefined;
  const wanted = local.toLowerCase();
  const allowedPrefixes = prefixes.map((p) => p.toLowerCase());
  for (const key of Object.keys(node)) {
    if (key.startsWith('@_')) continue;
    const idx = key.indexOf(':');
    const prefix = idx === -1 ? '' : key.slice(0, idx).toLowerCase();
    const localName = (idx === -1 ? key : key.slice(idx + 1)).toLowerCase();
    if (localName !== wanted) continue;
    if (idx === -1) {
      if (bare) return node[key];
    } else if (allowedPrefixes.includes(prefix)) {
      return node[key];
    }
  }
  return undefined;
}

/** 读取节点属性（大小写不敏感，按 names 顺序优先；允许 rdf:about / xml:lang 等带冒号属性）。 */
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

/** 递归提取节点文本（兼容字符串、CDATA、混合内容、数组与对象）。 */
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

function firstNonEmpty(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = typeof value === 'string' ? value : nodeText(value);
    if (text && text.trim()) return text.trim();
  }
  return '';
}

/** 去掉 HTML 标签并解码实体，返回一行纯文本。 */
function cleanText(value) {
  return normalizeWhitespace(stripHtml(nodeText(value)));
}

/** 把纯文本转成安全 HTML 段落。 */
function textToHtml(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  const escaped = escapeHtml(normalized);
  const blocks = escaped
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  if (!blocks.length) return '';
  return blocks.map((block) => `<p>${block.replace(/\n/g, '<br>')}</p>`).join('\n');
}

/** 把 fast-xml-parser 的节点对象序列化为 HTML（用于 Atom xhtml content）。 */
function serializeXmlNode(name, value) {
  if (Array.isArray(value)) return value.map((item) => serializeXmlNode(name, item)).join('');
  if (isObject(value)) {
    let attrs = '';
    for (const [key, attrValue] of Object.entries(value)) {
      if (!key.startsWith('@_')) continue;
      if (/^@_xmlns/i.test(key)) continue;
      attrs += ` ${key.slice(2)}="${escapeHtml(attrValue)}"`;
    }
    let inner = '';
    if ('#text' in value) inner += escapeHtml(nodeText(value['#text']));
    for (const [key, child] of Object.entries(value)) {
      if (key === '#text' || key.startsWith('@_')) continue;
      inner += serializeXmlNode(key, child);
    }
    return `<${name}${attrs}>${inner}</${name}>`;
  }
  return `<${name}>${escapeHtml(nodeText(value))}</${name}>`;
}

function serializeXmlValue(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => serializeXmlValue(item)).join('');
  if (isObject(value)) {
    if ('#text' in value && !Object.keys(value).some((key) => !key.startsWith('@_') && key !== '#text')) {
      return nodeText(value['#text']);
    }
    let out = '';
    if ('#text' in value) out += escapeHtml(nodeText(value['#text']));
    for (const [key, child] of Object.entries(value)) {
      if (key === '#text' || key.startsWith('@_')) continue;
      out += serializeXmlNode(key, child);
    }
    return out;
  }
  return nodeText(value);
}

/**
 * 把订阅源里的正文 / 摘要字段转成 HTML 字符串。
 *  - 含 HTML 标签的保留原样；
 *  - 纯文本转义后包成 <p>；
 *  - xhtml 节点序列化为 HTML。
 */
function htmlContent(value, type = '') {
  if (value == null) return '';
  let raw;
  if (typeof value === 'string') raw = value;
  else if (isObject(value)) raw = serializeXmlValue(value);
  else raw = nodeText(value);
  raw = String(raw ?? '').trim();
  if (!raw) return '';
  const kind = String(type || '').trim().toLowerCase();
  if (kind === 'xhtml') return raw;
  if (kind === 'text') return textToHtml(raw);
  // 有 HTML 标签则保留；否则转义并包装为段落。
  if (/<\/?[a-z][^>]*>/i.test(raw)) return raw;
  return textToHtml(raw);
}

/* ------------------------------------------------------------------ */
/* 日期                                                                */
/* ------------------------------------------------------------------ */

function isValidTimestamp(ts) {
  if (!Number.isFinite(ts)) return false;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return false;
  const year = date.getUTCFullYear();
  return year >= 1900 && year <= 2200;
}

/**
 * 解析 RFC 822 / ISO 8601 等常见日期格式，失败返回 null。
 */
function parseDate(value) {
  const raw = decodeEntities(nodeText(value)).trim();
  if (!raw) return null;
  // 纯数字时间戳（秒 / 毫秒）
  if (/^\d{10}$/.test(raw)) {
    const ts = Number(raw) * 1000;
    return isValidTimestamp(ts) ? ts : null;
  }
  if (/^\d{13}$/.test(raw)) {
    const ts = Number(raw);
    return isValidTimestamp(ts) ? ts : null;
  }
  const attempts = [raw];
  // 一些常见但 Date.parse 不认的变体
  const noWeekday = raw.replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+/i, '');
  if (noWeekday !== raw) attempts.push(noWeekday);
  // ISO 日期 + 空格时间
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw)) {
    attempts.push(raw.replace(' ', 'T'));
  }
  // 2024/01/02 12:00:00
  if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(raw)) {
    attempts.push(raw.replace(/\//g, '-').replace(' ', 'T'));
  }
  // 中文日期：2024年1月2日 12:00
  const cn = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(raw);
  if (cn) {
    const [, y, mo, d, h = '0', mi = '0', s = '0'] = cn;
    const ts = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    if (isValidTimestamp(ts)) return ts;
  }
  for (const candidate of attempts) {
    const ts = Date.parse(candidate);
    if (isValidTimestamp(ts)) return ts;
  }
  return null;
}

/** 依次尝试多个日期候选，返回第一个可解析的毫秒时间戳。 */
function firstDate(...values) {
  for (const value of values) {
    if (value == null) continue;
    const ts = parseDate(value);
    if (ts != null) return ts;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* URL / 图片                                                          */
/* ------------------------------------------------------------------ */

/** 解析为绝对 http(s) 地址；无 base 时仅接受已经是绝对地址的输入。 */
function resolveAbsoluteUrl(raw, base) {
  const value = decodeEntities(nodeText(raw)).trim();
  if (!value) return '';
  const cleanBase = typeof base === 'string' ? base.trim() : '';
  if (cleanBase && /^https?:\/\//i.test(cleanBase)) {
    return resolveUrl(value, cleanBase);
  }
  if (isHttpUrl(value)) return normalizeUrl(value);
  return '';
}

/** 读取 HTML 中第一张图片的地址。 */
function extractFirstImageFromHtml(html, base) {
  if (!html) return '';
  const imgRe = /<img\b[^>]*>/gi;
  let match;
  while ((match = imgRe.exec(String(html)))) {
    const tag = match[0];
    const attrs = {};
    const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let am;
    while ((am = attrRe.exec(tag))) {
      attrs[am[1].toLowerCase()] = am[2] ?? am[3] ?? am[4] ?? '';
    }
    const candidates = [
      attrs['data-src'], attrs['data-original'], attrs['data-lazy-src'],
      attrs['data-actualsrc'], attrs['data-url'], attrs['data-echo'], attrs.src,
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const resolved = resolveAbsoluteUrl(decodeEntities(candidate), base);
      if (resolved) return resolved;
    }
  }
  return '';
}

/** 判断 media:content 是否可能是一张图片。 */
function isImageMediaNode(node) {
  if (!isObject(node)) return true;
  const type = (getAttr(node, ['type']) || '').toLowerCase();
  const medium = (getAttr(node, ['medium']) || '').toLowerCase();
  if (type.startsWith('image/') || medium === 'image') return true;
  if (type || medium) return false;
  return true;
}

/**
 * 按契约优先级挑选条目封面图：
 * media:content → media:thumbnail → enclosure[type^=image] → itunes:image
 * → content 第一张图 → image 字段。
 */
function detectImage(item, contentHtml, base, enclosures = []) {
  const tryValue = (raw) => {
    if (!raw) return '';
    const value = typeof raw === 'string' ? raw : nodeText(raw);
    return resolveAbsoluteUrl(value, base);
  };
  const tryMediaNode = (node) => {
    if (!node) return '';
    if (typeof node === 'string') return tryValue(node);
    if (isObject(node)) {
      const url = getAttr(node, ['url', 'href', 'src']);
      return tryValue(url);
    }
    return '';
  };

  // media:content（含 media:group 内的）
  const mediaContents = [];
  for (const node of asArray(pickLocal(item, 'content', { prefixes: ['media'] }))) {
    if (isImageMediaNode(node)) mediaContents.push(node);
  }
  for (const group of asArray(pickLocal(item, 'group', { prefixes: ['media'] }))) {
    if (!isObject(group)) continue;
    for (const node of asArray(pickLocal(group, 'content', { prefixes: ['media'] }))) {
      if (isImageMediaNode(node)) mediaContents.push(node);
    }
  }
  for (const node of mediaContents) {
    const url = tryMediaNode(node);
    if (url) return url;
  }

  // media:thumbnail（含 media:group 内的）
  const thumbnails = [...asArray(pickLocal(item, 'thumbnail', { prefixes: ['media'] }))];
  for (const group of asArray(pickLocal(item, 'group', { prefixes: ['media'] }))) {
    if (isObject(group)) thumbnails.push(...asArray(pickLocal(group, 'thumbnail', { prefixes: ['media'] })));
  }
  for (const node of thumbnails) {
    const url = tryMediaNode(node);
    if (url) return url;
  }

  // enclosure[type^=image]
  for (const enc of enclosures) {
    if (/^image\//i.test(enc.type || '')) return enc.url;
  }

  // itunes:image
  for (const node of asArray(pickLocal(item, 'image', { prefixes: ['itunes'] }))) {
    if (isObject(node)) {
      const url = tryValue(getAttr(node, ['href', 'url']));
      if (url) return url;
    } else {
      const url = tryValue(node);
      if (url) return url;
    }
  }

  // content 中第一张图
  if (contentHtml) {
    const url = extractFirstImageFromHtml(contentHtml, base);
    if (url) return url;
  }

  // image 字段（RSS item <image> / JSON Feed item.image）
  for (const node of asArray(pick(item, ['image']))) {
    if (isObject(node)) {
      const url = tryValue(getAttr(node, ['url', 'href', 'src']) || pick(node, ['url', 'href', 'src']));
      if (url) return url;
    } else {
      const url = tryValue(node);
      if (url) return url;
    }
  }
  return '';
}

function normalizeEnclosures(list, base) {
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const url = resolveAbsoluteUrl(entry.url, base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const type = String(entry.type || '').trim().toLowerCase();
    const lengthNum = Number(entry.length);
    out.push({
      url,
      type,
      length: Number.isFinite(lengthNum) && lengthNum > 0 ? Math.floor(lengthNum) : 0,
    });
  }
  return out;
}

function normalizeCategories(nodes) {
  const out = [];
  const seen = new Set();
  for (const node of nodes) {
    let raw;
    if (isObject(node)) {
      raw = firstNonEmpty(getAttr(node, ['label', 'term']), nodeText(node));
    } else {
      raw = nodeText(node);
    }
    const text = cleanText(raw);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Atom link 选择                                                      */
/* ------------------------------------------------------------------ */

function atomLinkEntries(nodes) {
  const out = [];
  for (const node of asArray(nodes)) {
    if (typeof node === 'string') {
      out.push({ href: node, rel: 'alternate', type: '' });
    } else if (isObject(node)) {
      const href = getAttr(node, ['href', 'url']);
      if (!href) continue;
      const rel = (getAttr(node, ['rel']) || 'alternate').trim().toLowerCase();
      const type = (getAttr(node, ['type']) || '').trim().toLowerCase();
      out.push({ href, rel, type });
    }
  }
  return out;
}

/**
 * 从 Atom link 列表中挑选链接。
 * @param {Array} nodes link 节点
 * @param {string} base 解析相对地址的基准
 * @param {{ rels?: string[], preferHtml?: boolean, fallbackAny?: boolean }} [opts]
 */
function selectAtomLink(nodes, base, { rels = ['alternate'], preferHtml = true, fallbackAny = false } = {}) {
  const entries = atomLinkEntries(nodes);
  if (!entries.length) return '';
  const wanted = rels.map((rel) => rel.toLowerCase());
  let pool = entries.filter((entry) => wanted.includes(entry.rel));
  if (!pool.length && fallbackAny) pool = entries.filter((entry) => entry.rel !== 'enclosure' && entry.rel !== 'self');
  if (!pool.length && fallbackAny) pool = entries;
  if (!pool.length) return '';
  if (preferHtml) {
    const htmlPool = pool.filter((entry) => !entry.type || entry.type === 'text/html' || entry.type === 'application/xhtml+xml');
    if (htmlPool.length) pool = htmlPool;
  }
  for (const entry of pool) {
    const resolved = resolveAbsoluteUrl(entry.href, base);
    if (resolved) return resolved;
  }
  return '';
}

/** 从 RSS channel 里找 atom:link rel="self"（用于在未传 options.url 时推断 feed.url）。 */
function findAtomSelfHref(node, base) {
  if (!isObject(node)) return '';
  for (const key of Object.keys(node)) {
    if (key.startsWith('@_')) continue;
    const idx = key.indexOf(':');
    const local = (idx === -1 ? key : key.slice(idx + 1)).toLowerCase();
    if (local !== 'link') continue;
    for (const entry of atomLinkEntries(node[key])) {
      if (entry.rel === 'self' && entry.href) {
        const resolved = resolveAbsoluteUrl(entry.href, base);
        if (resolved) return resolved;
      }
    }
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* 通用 item 归一化                                                    */
/* ------------------------------------------------------------------ */

function finalizeItem(raw, ctx) {
  const { feedUrl, siteUrl, now, index } = ctx;
  const link = raw.link || '';
  const base = link || siteUrl || feedUrl;

  let contentHtml = String(raw.contentHtml || '').trim();
  if (!contentHtml && raw.summaryHtml && !ctx.isRdf) contentHtml = raw.summaryHtml;

  const contentText = truncate(normalizeWhitespace(stripHtml(contentHtml)), CONTENT_TEXT_MAX);
  let summary = normalizeWhitespace(stripHtml(raw.summaryHtml || ''));
  if (!summary) summary = truncate(contentText, SUMMARY_MAX);
  else summary = truncate(summary, SUMMARY_MAX);

  const title = cleanText(raw.title) || '无标题';
  const author = cleanText(raw.author);
  const publishedAt = raw.publishedAt != null && Number.isFinite(raw.publishedAt) ? raw.publishedAt : now;
  let image = raw.image || '';
  if (!image && contentHtml) image = extractFirstImageFromHtml(contentHtml, base);

  let guid = firstNonEmpty(raw.guid);
  if (!guid) guid = link || `${title}|${publishedAt}`;

  const item = {
    guid: String(guid),
    title,
    link,
    author,
    summary,
    contentHtml,
    contentText,
    publishedAt,
    image: image || '',
    categories: Array.isArray(raw.categories) ? raw.categories : [],
    enclosures: Array.isArray(raw.enclosures) ? raw.enclosures : [],
  };
  // 内部排序信息（返回前移除）
  Object.defineProperty(item, '_sort', {
    value: { ts: raw.publishedAt != null && Number.isFinite(raw.publishedAt) ? raw.publishedAt : null, index },
    enumerable: false,
    configurable: true,
  });
  return item;
}

function sortAndTrimItems(items) {
  const sorted = items
    .map((item, index) => ({ item, ts: item._sort?.ts ?? null, index }))
    .sort((a, b) => {
      if (a.ts != null && b.ts != null) {
        if (b.ts !== a.ts) return b.ts - a.ts;
        return a.index - b.index;
      }
      if (a.ts != null) return -1;
      if (b.ts != null) return 1;
      return a.index - b.index;
    })
    .slice(0, MAX_ITEMS)
    .map(({ item }) => {
      const copy = { ...item };
      delete copy._sort;
      return copy;
    });
  return sorted;
}

function normalizeFeed({ feedUrl, title, siteUrl, description, icon, language }) {
  const finalSiteUrl = siteUrl || '';
  const finalTitle = cleanText(title) || getHostname(finalSiteUrl || feedUrl) || '未命名订阅';
  return {
    url: feedUrl || '',
    title: finalTitle,
    siteUrl: finalSiteUrl,
    description: cleanText(description),
    icon: icon || '',
    language: cleanText(language),
  };
}

/* ------------------------------------------------------------------ */
/* RSS 2.0 / RDF item                                                  */
/* ------------------------------------------------------------------ */

function extractItemLink(node, base) {
  const linkNode = pick(node, ['link']);
  for (const entry of asArray(linkNode)) {
    if (typeof entry === 'string') {
      const resolved = resolveAbsoluteUrl(entry, base);
      if (resolved) return resolved;
    } else if (isObject(entry)) {
      const href = getAttr(entry, ['href', 'url']) || nodeText(entry);
      const resolved = resolveAbsoluteUrl(href, base);
      if (resolved) return resolved;
    }
  }
  return '';
}

function parseRssItem(node, ctx) {
  if (!isObject(node)) return null;
  const { feedUrl, siteUrl, now, index } = ctx;
  const base = siteUrl || feedUrl;

  // guid / rdf:about
  const guidNode = pick(node, ['guid', 'id']);
  const rawGuid = firstNonEmpty(
    isObject(guidNode) ? nodeText(guidNode) : guidNode,
    getAttr(node, ['rdf:about', 'about']),
  );

  let link = extractItemLink(node, base);
  if (!link && rawGuid && isHttpUrl(rawGuid)) {
    const isPermaLink = isObject(guidNode) ? getAttr(guidNode, ['isPermaLink']) : '';
    if (isPermaLink.toLowerCase() !== 'false') {
      link = normalizeUrl(rawGuid);
    }
  }
  const itemBase = link || base;

  const encodedNode = pickLocal(node, 'encoded', { prefixes: ['content'], bare: true });
  const descriptionNode = pick(node, ['description', 'summary', 'subtitle']);
  const descriptionHtml = htmlContent(descriptionNode, '');
  const encodedHtml = encodedNode !== undefined ? htmlContent(encodedNode, '') : '';
  // RSS 2.0 的 description 常承载全文，缺失 content:encoded 时回退到 description；
  // RDF / RSS 1.0 的 description 语义更接近摘要，仅 content:encoded 作为正文，
  // 这样 summary 与 contentHtml 不会重复，后台/阅读器会用 summary 兜底展示。
  const contentHtml = encodedHtml || (ctx.isRdf ? '' : descriptionHtml);

  const authorNode = firstNonEmpty(
    pickLocal(node, 'creator', { prefixes: ['dc'], bare: true }),
    pick(node, ['author']),
    pickLocal(node, 'author', { prefixes: ['itunes'] }),
  );

  const publishedAt = firstDate(
    pick(node, ['pubDate']),
    pick(node, ['published']),
    pick(node, ['updated']),
    pick(node, ['date']),
    pick(node, ['issued']),
    pick(node, ['created']),
    pickLocal(node, 'date', { prefixes: ['dc', 'dcterms'] }),
  );

  // enclosures
  const enclosureNodes = asArray(pick(node, ['enclosure']));
  const rawEnclosures = [];
  for (const enc of enclosureNodes) {
    if (!isObject(enc)) continue;
    rawEnclosures.push({
      url: getAttr(enc, ['url', 'href']),
      type: getAttr(enc, ['type']),
      length: getAttr(enc, ['length']),
    });
  }
  const enclosures = normalizeEnclosures(rawEnclosures, itemBase);

  const categoryNodes = [
    ...asArray(pick(node, ['category'])),
    ...asArray(pickLocal(node, 'subject', { prefixes: ['dc'], bare: true })),
  ];

  const image = detectImage(node, contentHtml, itemBase, enclosures);

  return finalizeItem({
    guid: rawGuid,
    title: pick(node, ['title']),
    link,
    author: authorNode,
    summaryHtml: descriptionHtml,
    contentHtml,
    publishedAt,
    image,
    categories: normalizeCategories(categoryNodes),
    enclosures,
  }, { feedUrl, siteUrl, now, index, isRdf: Boolean(ctx.isRdf) });
}

function parseRss(root, ctx) {
  const channelNode = pick(root, ['channel']);
  const channel = Array.isArray(channelNode) ? channelNode[0] : channelNode;
  if (!isObject(channel)) {
    throw new FeedParseError(`${NOT_FEED_MESSAGE}（缺少 channel 节点）`, 'NOT_FEED');
  }
  let feedUrl = ctx.feedUrl;
  const rawSiteNode = pick(channel, ['link']);
  let siteUrl = '';
  for (const entry of asArray(rawSiteNode)) {
    if (typeof entry === 'string') {
      siteUrl = resolveAbsoluteUrl(entry, feedUrl);
    } else if (isObject(entry)) {
      siteUrl = resolveAbsoluteUrl(getAttr(entry, ['href', 'url']) || nodeText(entry), feedUrl);
    }
    if (siteUrl) break;
  }
  if (!feedUrl) feedUrl = findAtomSelfHref(channel, siteUrl);
  const base = siteUrl || feedUrl;

  // feed icon：channel.image.url / itunes:image
  let iconRaw = '';
  const imageNode = pick(channel, ['image']);
  if (typeof imageNode === 'string') iconRaw = imageNode;
  else if (isObject(imageNode)) {
    iconRaw = firstNonEmpty(
      pick(imageNode, ['url']),
      getAttr(imageNode, ['rdf:resource', 'resource', 'href', 'url']),
    );
  }
  if (!iconRaw) {
    const itunesImage = pickLocal(channel, 'image', { prefixes: ['itunes'] });
    const firstItunes = asArray(itunesImage)[0];
    if (isObject(firstItunes)) iconRaw = getAttr(firstItunes, ['href', 'url']);
    else if (typeof firstItunes === 'string') iconRaw = firstItunes;
  }
  const icon = resolveAbsoluteUrl(iconRaw, base);

  const language = firstNonEmpty(
    pick(channel, ['language']),
    pickLocal(channel, 'language', { prefixes: ['dc'] }),
    getAttr(channel, ['xml:lang', 'lang']),
  );

  const feed = normalizeFeed({
    feedUrl,
    title: pick(channel, ['title']),
    siteUrl,
    description: pick(channel, ['description', 'subtitle']),
    icon,
    language,
  });

  const itemNodes = [
    ...asArray(pick(channel, ['item'])),
    ...asArray(pick(root, ['item'])),
  ];
  const items = [];
  itemNodes.forEach((node, index) => {
    const item = parseRssItem(node, { feedUrl, siteUrl, now: ctx.now, index });
    if (item) items.push(item);
  });
  return { feed, items: sortAndTrimItems(items) };
}

function parseRdf(root, ctx) {
  const channelNode = pick(root, ['channel']);
  const channel = Array.isArray(channelNode) ? channelNode[0] : channelNode;
  const itemNodes = [...asArray(pick(root, ['item'])), ...(isObject(channel) ? asArray(pick(channel, ['item'])) : [])];
  if (!isObject(channel) && !itemNodes.length) {
    throw new FeedParseError(`${NOT_FEED_MESSAGE}（缺少 channel / item 节点）`, 'NOT_FEED');
  }
  let feedUrl = ctx.feedUrl;
  const channelObj = isObject(channel) ? channel : {};
  let siteUrl = '';
  for (const entry of asArray(pick(channelObj, ['link']))) {
    if (typeof entry === 'string') siteUrl = resolveAbsoluteUrl(entry, feedUrl);
    else if (isObject(entry)) siteUrl = resolveAbsoluteUrl(getAttr(entry, ['href', 'url']) || nodeText(entry), feedUrl);
    if (siteUrl) break;
  }
  if (!feedUrl) feedUrl = findAtomSelfHref(channelObj, siteUrl);
  const base = siteUrl || feedUrl;

  let iconRaw = '';
  const imageNode = pick(channelObj, ['image']);
  if (typeof imageNode === 'string') iconRaw = imageNode;
  else if (isObject(imageNode)) {
    iconRaw = firstNonEmpty(
      pick(imageNode, ['url']),
      getAttr(imageNode, ['rdf:resource', 'resource', 'href', 'url']),
    );
  }
  const icon = resolveAbsoluteUrl(iconRaw, base);

  const language = firstNonEmpty(
    pick(channelObj, ['language']),
    pickLocal(channelObj, 'language', { prefixes: ['dc'] }),
    getAttr(channelObj, ['xml:lang', 'lang']),
  );

  const feed = normalizeFeed({
    feedUrl,
    title: pick(channelObj, ['title']),
    siteUrl,
    description: pick(channelObj, ['description']),
    icon,
    language,
  });

  const items = [];
  itemNodes.forEach((node, index) => {
    const item = parseRssItem(node, { feedUrl, siteUrl, now: ctx.now, index, isRdf: true });
    if (item) items.push(item);
  });
  return { feed, items: sortAndTrimItems(items) };
}

/* ------------------------------------------------------------------ */
/* Atom 1.0                                                            */
/* ------------------------------------------------------------------ */

function parseAtom(root, ctx) {
  if (!isObject(root)) {
    throw new FeedParseError(`${NOT_FEED_MESSAGE}（缺少 feed 节点）`, 'NOT_FEED');
  }
  const feedLinks = asArray(pick(root, ['link']));
  let feedUrl = ctx.feedUrl;
  const siteUrl = selectAtomLink(feedLinks, feedUrl, { rels: ['alternate'], preferHtml: true, fallbackAny: true });
  if (!feedUrl) feedUrl = selectAtomLink(feedLinks, siteUrl, { rels: ['self'], preferHtml: false });

  let iconRaw = '';
  const iconNode = pick(root, ['icon', 'logo']);
  for (const node of asArray(iconNode)) {
    const text = typeof node === 'string' ? node : nodeText(node);
    if (text && text.trim()) { iconRaw = text.trim(); break; }
  }
  const base = siteUrl || feedUrl;
  const icon = resolveAbsoluteUrl(iconRaw, base);
  const language = firstNonEmpty(
    pick(root, ['language']),
    pickLocal(root, 'language', { prefixes: ['dc'] }),
    getAttr(root, ['xml:lang', 'lang']),
  );

  const feed = normalizeFeed({
    feedUrl,
    title: pick(root, ['title']),
    siteUrl,
    description: pick(root, ['subtitle', 'description', 'tagline']),
    icon,
    language,
  });

  const entryNodes = asArray(pick(root, ['entry']));
  const items = [];
  entryNodes.forEach((entry, index) => {
    if (!isObject(entry)) return;
    const links = asArray(pick(entry, ['link']));
    const link = selectAtomLink(links, base, { rels: ['alternate'], preferHtml: true, fallbackAny: true });
    const itemBase = link || base;

    // content / summary
    const contentNode = pick(entry, ['content']);
    const contentType = isObject(contentNode) ? getAttr(contentNode, ['type']) : '';
    const contentHtmlRaw = htmlContent(contentNode, contentType);
    const summaryNode = pick(entry, ['summary']);
    const summaryType = isObject(summaryNode) ? getAttr(summaryNode, ['type']) : '';
    const summaryHtmlRaw = htmlContent(summaryNode, summaryType);
    const contentHtml = contentHtmlRaw || summaryHtmlRaw;

    // author
    const authors = [];
    for (const authorNode of asArray(pick(entry, ['author']))) {
      if (typeof authorNode === 'string') {
        const name = cleanText(authorNode);
        if (name) authors.push(name);
      } else if (isObject(authorNode)) {
        const name = cleanText(firstNonEmpty(pick(authorNode, ['name']), nodeText(authorNode)));
        if (name) authors.push(name);
      }
    }
    if (!authors.length) {
      const fallbackAuthor = firstNonEmpty(
        pickLocal(entry, 'creator', { prefixes: ['dc'], bare: true }),
        pickLocal(entry, 'author', { prefixes: ['itunes'] }),
      );
      const name = cleanText(fallbackAuthor);
      if (name) authors.push(name);
    }

    // date
    const publishedAt = firstDate(
      pick(entry, ['published']),
      pick(entry, ['issued']),
      pick(entry, ['created']),
      pick(entry, ['updated']),
      pick(entry, ['modified']),
      pickLocal(entry, 'date', { prefixes: ['dc', 'dcterms'] }),
    );

    // enclosures（rel="enclosure"）
    const rawEnclosures = [];
    for (const entryLink of atomLinkEntries(links)) {
      if (entryLink.rel !== 'enclosure') continue;
      rawEnclosures.push({
        url: entryLink.href,
        type: entryLink.type,
        length: '',
      });
    }
    const enclosures = normalizeEnclosures(rawEnclosures, itemBase);

    // categories
    const categoryNodes = [
      ...asArray(pick(entry, ['category'])),
      ...asArray(pickLocal(entry, 'subject', { prefixes: ['dc'], bare: true })),
    ];

    // guid
    const guidNode = pick(entry, ['id']);
    const rawGuid = firstNonEmpty(isObject(guidNode) ? nodeText(guidNode) : guidNode, getAttr(entry, ['rdf:about']));

    const image = detectImage(entry, contentHtml, itemBase, enclosures);

    items.push(finalizeItem({
      guid: rawGuid,
      title: pick(entry, ['title']),
      link,
      author: authors.join(', '),
      summaryHtml: summaryHtmlRaw || contentHtml,
      contentHtml,
      publishedAt,
      image,
      categories: normalizeCategories(categoryNodes),
      enclosures,
    }, { feedUrl, siteUrl, now: ctx.now, index }));
  });

  return { feed, items: sortAndTrimItems(items) };
}

/* ------------------------------------------------------------------ */
/* JSON Feed                                                           */
/* ------------------------------------------------------------------ */

function jsonAuthorName(item) {
  const names = [];
  for (const author of asArray(item.authors ?? item.author)) {
    if (typeof author === 'string') {
      if (author.trim()) names.push(author.trim());
    } else if (isObject(author)) {
      const name = firstNonEmpty(author.name);
      if (name) names.push(name);
    }
  }
  return names.join(', ');
}

function parseJsonFeed(text, options, ctx) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new FeedParseError(`JSON 解析失败：${error?.message || '格式不正确'}`, 'JSON_PARSE_ERROR');
  }
  if (!isObject(data) || typeof data.version !== 'string' || !JSON_FEED_VERSION_RE.test(data.version.trim())) {
    throw new FeedParseError(NOT_FEED_MESSAGE, 'NOT_FEED');
  }
  const { now } = ctx;
  const rawFeedUrl = ctx.feedUrl || normalizeUrl(data.feed_url || '') || '';
  const feedUrl = rawFeedUrl;
  const siteUrl = resolveAbsoluteUrl(data.home_page_url, feedUrl);
  const icon = resolveAbsoluteUrl(data.icon || data.favicon || '', siteUrl || feedUrl);
  const feed = normalizeFeed({
    feedUrl,
    title: data.title,
    siteUrl,
    description: data.description,
    icon,
    language: data.language,
  });

  const items = [];
  asArray(data.items).forEach((item, index) => {
    if (!isObject(item)) return;
    const link = resolveAbsoluteUrl(item.url, feedUrl);
    const itemBase = link || siteUrl || feedUrl;

    const contentHtmlRaw = htmlContent(item.content_html, 'html');
    const contentTextHtml = htmlContent(item.content_text, 'text');
    const summaryHtmlRaw = htmlContent(item.summary, '');
    const contentHtml = contentHtmlRaw || contentTextHtml || summaryHtmlRaw;

    const rawEnclosures = [];
    for (const attachment of asArray(item.attachments)) {
      if (!isObject(attachment)) continue;
      rawEnclosures.push({
        url: attachment.url,
        type: attachment.mime_type || attachment.type || '',
        length: attachment.size_in_bytes ?? attachment.length ?? '',
      });
    }
    const enclosures = normalizeEnclosures(rawEnclosures, itemBase);

    // JSON Feed 1.1 的 image / banner_image 作为 image 字段来源
    const imageField = item.image ?? item.banner_image ?? '';
    const image = detectImage({ image: imageField }, contentHtml, itemBase, enclosures);

    const categories = normalizeCategories([
      ...asArray(item.tags),
      ...asArray(item.categories),
    ]);

    const guid = item.id != null && String(item.id).trim() ? String(item.id).trim() : '';
    const publishedAt = firstDate(item.date_published, item.date_modified);

    items.push(finalizeItem({
      guid,
      title: item.title,
      link,
      author: jsonAuthorName(item),
      summaryHtml: summaryHtmlRaw || contentTextHtml || contentHtml,
      contentHtml,
      publishedAt,
      image,
      categories,
      enclosures,
    }, { feedUrl, siteUrl, now, index }));
  });

  return { feed, items: sortAndTrimItems(items) };
}

/* ------------------------------------------------------------------ */
/* XML 解析入口                                                        */
/* ------------------------------------------------------------------ */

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

function detectXmlRoot(doc) {
  if (!isObject(doc)) return null;
  const keys = Object.keys(doc).filter((key) => !key.startsWith('@_') && key !== '#text' && !key.startsWith('?'));
  for (const key of keys) {
    const idx = key.indexOf(':');
    const local = (idx === -1 ? key : key.slice(idx + 1)).toLowerCase();
    if (local === 'rss') return { kind: 'rss', root: doc[key] };
    if (local === 'feed') return { kind: 'atom', root: doc[key] };
    if (local === 'rdf') return { kind: 'rdf', root: doc[key] };
    if (local === 'channel') return { kind: 'rss', root: { channel: doc[key] } };
    if (local === 'html' || local === 'head' || local === 'body') return { kind: 'html', root: doc[key] };
  }
  return null;
}

/**
 * 解析 RSS 2.0 / Atom 1.0 / RDF (RSS 1.0) / JSON Feed 文本。
 *
 * @param {string} text 原始响应文本
 * @param {{ url?: string, contentType?: string, now?: number }} [options]
 * @returns {{ feed: {url:string,title:string,siteUrl:string,description:string,icon:string,language:string},
 *   items: Array<{guid:string,title:string,link:string,author:string,summary:string,contentHtml:string,
 *   contentText:string,publishedAt:number,image:string,categories:string[],enclosures:Array}> }}
 * @throws {FeedParseError}
 */
export function parseFeed(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const rawText = text == null ? '' : String(text);
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new FeedParseError('返回的内容为空，无法解析订阅源', 'EMPTY');
  }
  const contentType = String(opts.contentType || '').toLowerCase();
  const feedUrl = normalizeUrl(opts.url || '') || '';
  const now = opts.now != null && Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const ctx = { feedUrl, now };

  // JSON Feed：以内容开头为准，其次看 Content-Type。
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || (!trimmed.startsWith('<') && contentType.includes('json'))) {
    return parseJsonFeed(trimmed, opts, ctx);
  }

  if (!trimmed.startsWith('<')) {
    throw new FeedParseError(NOT_FEED_MESSAGE, 'NOT_FEED');
  }

  // XML 校验
  const validation = XMLValidator.validate(trimmed);
  if (validation !== true) {
    const err = validation?.err || {};
    const where = err.line ? `（第 ${err.line} 行）` : '';
    throw new FeedParseError(`XML 解析失败：${err.msg || 'XML 格式不正确'}${where}`, 'XML_PARSE_ERROR');
  }

  let doc;
  try {
    doc = createXmlParser().parse(trimmed);
  } catch (error) {
    throw new FeedParseError(`XML 解析失败：${error?.message || '格式不正确'}`, 'XML_PARSE_ERROR');
  }

  const detected = detectXmlRoot(doc);
  if (!detected || detected.kind === 'html') {
    throw new FeedParseError(NOT_FEED_MESSAGE, 'NOT_FEED');
  }

  if (detected.kind === 'rss') return parseRss(detected.root, ctx);
  if (detected.kind === 'atom') return parseAtom(detected.root, ctx);
  if (detected.kind === 'rdf') return parseRdf(detected.root, ctx);
  throw new FeedParseError(NOT_FEED_MESSAGE, 'NOT_FEED');
}

/* ------------------------------------------------------------------ */
/* HTML 订阅发现                                                       */
/* ------------------------------------------------------------------ */

const FEED_TYPE_RE = /(?:rss|atom|rdf|feed|json|xml)/i;
const FEED_HREF_RE = /(?:\.(?:rss|atom|xml|json)(?:[?#]|$))|(?:\/(?:feed|rss|atom|feeds|rss\.xml|atom\.xml|index\.xml|feed\.json|atom\.json)(?:[/?#]|$))/i;

function parseHtmlAttributes(tag) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = attrRe.exec(tag))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function resolveDiscoveryUrl(href, baseUrl) {
  const value = decodeEntities(String(href || '')).trim();
  if (!value) return '';
  const base = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (base && /^https?:\/\//i.test(base)) {
    try {
      const url = new URL(value, base);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch {
      return '';
    }
    return '';
  }
  if (isHttpUrl(value)) {
    try {
      return new URL(value).href;
    } catch {
      return '';
    }
  }
  return '';
}

function inferFeedType(type, href) {
  const given = String(type || '').trim().toLowerCase();
  if (given) return given;
  const value = String(href || '').toLowerCase();
  if (/(?:\.json|feed\.json|atom\.json)(?:[?#]|$)/.test(value)) return 'application/feed+json';
  if (/(?:\.atom|atom\.xml|\/atom)(?:[?#/]|$)/.test(value)) return 'application/atom+xml';
  return 'application/rss+xml';
}

function extractHtmlTitle(html) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  if (!match) return '';
  return normalizeWhitespace(decodeEntities(match[1].replace(/<[^>]*>/g, ' ')));
}

/**
 * 从 HTML 中提取 <link rel="alternate"> 订阅源候选。
 *
 * @param {string} html
 * @param {string} baseUrl
 * @returns {Array<{url:string,title:string,type:string}>}
 */
export function discoverFeedsFromHtml(html, baseUrl) {
  const source = String(html ?? '');
  if (!source) return [];
  const results = [];
  const seen = new Set();
  const pageTitle = extractHtmlTitle(source);
  const linkRe = /<link\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let match;
  while ((match = linkRe.exec(source))) {
    const attrs = parseHtmlAttributes(match[0]);
    const rel = String(attrs.rel || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!rel.includes('alternate')) continue;
    const href = decodeEntities(attrs.href || '').trim();
    if (!href) continue;
    const type = String(attrs.type || '').trim().toLowerCase();
    const isFeedType = Boolean(type) && FEED_TYPE_RE.test(type);
    const isHtmlType = type === 'text/html' || type === 'application/xhtml+xml';
    if (isHtmlType) continue;
    if (!isFeedType && !(type === '' && FEED_HREF_RE.test(href))) continue;
    const url = resolveDiscoveryUrl(href, baseUrl);
    if (!url) continue;
    const key = normalizeUrl(url) || url;
    if (seen.has(key)) continue;
    seen.add(key);
    const title = normalizeWhitespace(decodeEntities(attrs.title || '')) || pageTitle || '';
    results.push({ url, title, type: inferFeedType(type, href) });
  }
  return results;
}

/* ------------------------------------------------------------------ */
/* 内容类型探测辅助                                                    */
/* ------------------------------------------------------------------ */

function stripXmlPrologue(text) {
  let out = String(text ?? '').replace(/^\uFEFF/, '').trimStart();
  // 循环剥离 XML 声明、处理指令、注释、DOCTYPE。
  for (let i = 0; i < 6; i += 1) {
    const before = out;
    out = out
      .replace(/^<\?xml[\s\S]*?\?>\s*/i, '')
      .replace(/^<\?[\s\S]*?\?>\s*/, '')
      .replace(/^<!--[\s\S]*?-->\s*/, '')
      .replace(/^<!DOCTYPE[^>]*>\s*/i, '');
    if (out === before) break;
  }
  return out;
}

/**
 * 粗略判断响应是否像订阅源（用于探测）。
 * @param {string} text
 * @param {string} [contentType]
 * @returns {boolean}
 */
export function looksLikeFeed(text, contentType) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return false;
  const ct = String(contentType || '').toLowerCase();

  if (raw.startsWith('{')) {
    try {
      const data = JSON.parse(raw);
      return isObject(data) && typeof data.version === 'string' && JSON_FEED_VERSION_RE.test(data.version.trim());
    } catch {
      return false;
    }
  }
  if (raw.startsWith('[')) return false;

  if (raw.startsWith('<')) {
    const rootText = stripXmlPrologue(raw);
    if (/^<(?:rss|feed|rdf(?::rdf)?|channel)(?:\s|>|\/)/i.test(rootText)) return true;
    if (/^<(?:!doctype\s+html|html)(?:\s|>)/i.test(raw)) return false;
    if (ct.includes('html')) return false;
    if (/(?:rss|atom|rdf|feed\+json)/.test(ct)) return true;
    return false;
  }

  if (/(?:rss|atom|rdf|feed\+json)/.test(ct)) return true;
  return false;
}

/**
 * 判断响应是否像 HTML 页面（用于探测）。
 * @param {string} text
 * @param {string} [contentType]
 * @returns {boolean}
 */
export function looksLikeHtml(text, contentType) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return false;
  const ct = String(contentType || '').toLowerCase();

  if (raw.startsWith('{') || raw.startsWith('[')) return false;
  if (raw.startsWith('<')) {
    const rootText = stripXmlPrologue(raw);
    if (/^<(?:rss|feed|rdf(?::rdf)?|channel)(?:\s|>|\/)/i.test(rootText)) return false;
    if (/^<!doctype\s+html(?:\s|>)/i.test(raw) || /^<html(?:\s|>)/i.test(raw)) return true;
    const head = raw.slice(0, 4096);
    if (/<html[\s>]/i.test(head) || /<head[\s>]/i.test(head) || /<body[\s>]/i.test(head)) return true;
  }
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  if (ct.includes('json') || ct.includes('rss') || ct.includes('atom') || ct.includes('rdf') || ct.includes('xml')) return false;
  if (raw.startsWith('<') && /<(?:link|meta|title|div|p|a|article|main|section|ul|ol|h[1-6])\b/i.test(raw.slice(0, 4096))) return true;
  return false;
}

export default parseFeed;
