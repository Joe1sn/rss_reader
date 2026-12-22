/**
 * 拾光 RSS — 文章 HTML 净化
 *
 * 使用 vendor/purify.js（DOMPurify）做严格白名单过滤，并在净化前后用 DOM
 * 重写相对链接 / 懒加载图片 / 跟踪像素等。
 *
 * 兼容性：
 *  - 浏览器：vendor/purify.js 的默认导出是 DOMPurify 实例（带 .sanitize）。
 *  - Node 测试：默认导出是 factory（typeof function，无 .sanitize），需要传
 *    jsdom 的 window 调用 factory(window) 得到实例。
 *  - 没有可用 DOM 时退回保守的正则净化，保证后台等环境也不会输出危险 HTML。
 */

import purify from '../../vendor/purify.js';
import { decodeEntities, escapeHtml } from './utils.js';

/** 严格标签白名单（其余标签一律移除）。 */
const ALLOWED_TAGS = Object.freeze([
  'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'figure', 'figcaption', 'img', 'a',
  'strong', 'em', 'b', 'i', 'u', 's', 'del', 'ins', 'mark', 'sub', 'sup',
  'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'dl', 'dt', 'dd', 'span', 'div', 'section', 'article',
  'details', 'summary', 'video', 'audio', 'source', 'picture',
]);

/** 明确禁止的标签（即使误加入白名单也不允许）。 */
const FORBID_TAGS = Object.freeze([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button',
  'textarea', 'select', 'option', 'link', 'meta', 'base', 'svg', 'math',
  'template', 'noscript', 'frame', 'frameset', 'applet', 'canvas', 'audio',
  'video', 'title', 'head', 'body', 'html',
].filter((tag) => !['audio', 'video'].includes(tag)));

/** 所有标签都可能出现的属性。 */
const BASE_ATTRS = Object.freeze(['title', 'lang', 'dir']);

/** 按标签进一步限制属性（严格白名单）。 */
const TAG_ATTRS = Object.freeze({
  a: ['href', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'loading', 'decoding', 'referrerpolicy'],
  video: ['src', 'poster', 'controls', 'preload', 'loop', 'muted', 'playsinline', 'width', 'height'],
  audio: ['src', 'controls', 'preload', 'loop', 'muted', 'playsinline'],
  source: ['src', 'type'],
  blockquote: ['cite'],
  del: ['cite', 'datetime'],
  ins: ['cite', 'datetime'],
  table: ['width', 'height'],
  td: ['colspan', 'rowspan', 'width', 'height'],
  th: ['colspan', 'rowspan', 'scope', 'width', 'height'],
  ol: ['start', 'reversed', 'type'],
  details: ['open'],
  // 代码块只保留语言提示类名（language-js / lang-python），其余 class 一律剥离
  code: ['class'],
  pre: ['class'],
});

const ALLOWED_ATTR = Object.freeze([
  'href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'start', 'reversed',
  'datetime', 'cite', 'lang', 'dir', 'width', 'height', 'controls', 'poster',
  'preload', 'loop', 'muted', 'playsinline', 'target', 'rel', 'loading',
  'decoding', 'referrerpolicy', 'open', 'scope', 'type', 'class',
]);

const FORBID_ATTR = Object.freeze(['style', 'id', 'srcset', 'sizes', 'name', 'background']);

/** 代码语言类名：language-xxx / lang-xxx（highlight.js 识别的形式）。 */
const LANGUAGE_CLASS_RE = /^(?:language|lang)-[a-z0-9_+#.-]{1,32}$/i;

/**
 * 仅允许 code / pre 上保留安全的语言提示类，用于后续语法高亮。
 * 其他标签或任意其他 class 一律返回空字符串。
 */
function sanitizeLanguageClass(tag, value) {
  if (tag !== 'code' && tag !== 'pre') return '';
  return String(value || '')
    .split(/\s+/)
    .filter((token) => LANGUAGE_CLASS_RE.test(token))
    .join(' ');
}

const ALLOWED_TAG_SET = new Set(ALLOWED_TAGS);

/** DOMPurify 配置：严格白名单 + 禁止 data/aria 属性。 */
const PURIFY_CONFIG = Object.freeze({
  ALLOWED_TAGS: [...ALLOWED_TAGS],
  ALLOWED_ATTR: [...ALLOWED_ATTR],
  FORBID_TAGS: [...FORBID_TAGS],
  FORBID_ATTR: [...FORBID_ATTR],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  ALLOW_SELF_CLOSE_IN_ATTR: false,
  SAFE_FOR_TEMPLATES: false,
  KEEP_CONTENT: true,
  WHOLE_DOCUMENT: false,
  RETURN_DOM: false,
  RETURN_DOM_FRAGMENT: false,
});

/** 懒加载图片候选属性（按优先级）。 */
const LAZY_SRC_ATTRS = Object.freeze([
  'data-src', 'data-original', 'data-lazy-src', 'data-actualsrc',
  'data-url', 'data-echo', 'data-lazy', 'data-original-src',
]);

const TRACKING_RE = /(track(?:ing|er)?|pixel|beacon|spacer|analytics|stat(?:s)?|1x1|clear\.gif|blank\.gif|transparent\.gif)/i;

const purifierCache = new WeakMap();

/** 获取可用的 DOMPurify 实例（兼容浏览器实例与 Node factory）。 */
function getPurifier(win) {
  if (!win || !win.document) return null;
  if (purify && typeof purify.sanitize === 'function') return purify;
  if (typeof purify === 'function') {
    try {
      const instance = purify(win);
      if (instance && typeof instance.sanitize === 'function') return instance;
    } catch {
      /* ignore */
    }
  }
  if (purify && purify.default && typeof purify.default.sanitize === 'function') return purify.default;
  return null;
}

function getPurifierCached(win) {
  if (!win) return null;
  if (purify && typeof purify.sanitize === 'function') return purify;
  if (purifierCache.has(win)) return purifierCache.get(win);
  const instance = getPurifier(win);
  if (instance) purifierCache.set(win, instance);
  return instance;
}

/** 解析 HTML 片段为 detached document（不会执行脚本或加载资源）。 */
function parseHtml(win, html) {
  try {
    if (win.DOMParser) {
      return new win.DOMParser().parseFromString(String(html), 'text/html');
    }
  } catch {
    /* fall through */
  }
  const doc = win.document.implementation.createHTMLDocument('');
  doc.body.innerHTML = String(html);
  return doc;
}

function stripControl(value) {
  return String(value ?? '').replace(/[\u0000-\u0020\u007f]+/g, '');
}

function isHttp(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)(?:;[^,]*)?,/i;

/**
 * 把内容里的地址解析成允许的绝对 / 相对地址。
 * kind: 'link' | 'image' | 'media'
 */
function resolveContentUrl(raw, baseUrl, kind = 'link') {
  let value = String(raw ?? '').trim();
  if (!value) return '';
  value = value.replace(/[\u0000-\u001f\u007f]+/g, '');
  const compact = stripControl(value).toLowerCase();
  if (!compact) return '';

  // 危险协议一律拒绝（包括换行 / 制表符混淆）。
  if (/^(?:javascript|vbscript|file|blob|filesystem|about):/i.test(compact)) return '';

  if (kind === 'image') {
    if (DATA_IMAGE_RE.test(value)) return value;
    if (/^data:/i.test(compact)) return ''; // 拒绝 data:image/svg+xml 等
  }

  if (/^mailto:/i.test(compact)) {
    return kind === 'link' ? value : '';
  }

  const hasBase = typeof baseUrl === 'string' && /^https?:\/\//i.test(baseUrl.trim());
  if (hasBase) {
    try {
      const u = new URL(value, baseUrl.trim());
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
      return '';
    } catch {
      return '';
    }
  }

  // 没有 baseUrl：保留相对地址（http(s) 绝对地址规范化）。
  if (/^https?:\/\//i.test(value)) {
    try {
      return new URL(value).href;
    } catch {
      return '';
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(compact)) return '';
  return value;
}

function resolveLinkUrl(raw, baseUrl) {
  return resolveContentUrl(raw, baseUrl, 'link');
}

function resolveImageUrl(raw, baseUrl) {
  return resolveContentUrl(raw, baseUrl, 'image');
}

function resolveMediaUrl(raw, baseUrl) {
  return resolveContentUrl(raw, baseUrl, 'media');
}

function getAttr(el, name) {
  return el.getAttribute(name);
}

function setAttr(el, name, value) {
  if (value == null || value === '') el.removeAttribute(name);
  else el.setAttribute(name, String(value));
}

/** 解析图片的宽高（含内联 style 里的 width/height）。 */
function getDimensions(el) {
  let width = Number.parseFloat(getAttr(el, 'width') || '');
  let height = Number.parseFloat(getAttr(el, 'height') || '');
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    const style = getAttr(el, 'style') || '';
    const wm = /(?:^|;)\s*width\s*:\s*([\d.]+)\s*(?:px)?/i.exec(style);
    const hm = /(?:^|;)\s*height\s*:\s*([\d.]+)\s*(?:px)?/i.exec(style);
    if (!Number.isFinite(width) && wm) width = Number.parseFloat(wm[1]);
    if (!Number.isFinite(height) && hm) height = Number.parseFloat(hm[1]);
  }
  return { width: Number.isFinite(width) ? width : null, height: Number.isFinite(height) ? height : null };
}

/** 判断是否为 1x1 跟踪像素。 */
function isTrackingPixel(el, url) {
  const { width, height } = getDimensions(el);
  if (width == null && height == null) return false;
  const tiny = (width != null && width <= 1) || (height != null && height <= 1);
  if (!tiny) return false;
  const hint = [
    url,
    getAttr(el, 'class') || '',
    getAttr(el, 'id') || '',
    getAttr(el, 'alt') || '',
    getAttr(el, 'title') || '',
  ].join(' ');
  if (TRACKING_RE.test(hint)) return true;
  // 明确 1x1（或 0 尺寸）的图片基本都是跟踪 / 占位像素。
  return (width != null && width <= 1) && (height != null && height <= 1);
}

/** 从 srcset 中取第一个候选地址。 */
function firstSrcsetUrl(srcset) {
  if (!srcset) return '';
  const first = String(srcset).split(',')[0]?.trim() || '';
  return first.split(/\s+/)[0] || '';
}

/** 是否像占位图（用于决定是否优先使用懒加载地址）。 */
function isPlaceholderSrc(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return true;
  if (v === 'about:blank' || v === '#' || v === '/') return true;
  if (/^data:image\/gif;base64,r0lgodlh/.test(v)) return true; // 1x1 gif
  if (/^data:image\/svg\+xml/.test(v) && v.length < 400) return true;
  if (/^data:image\/(?:png|gif);base64,[a-z0-9+/=]{0,80}$/i.test(v)) return true;
  return false;
}

/** 从 img 元素上选出最合适的图片地址并校验。 */
function pickImageUrl(el, baseUrl) {
  const candidates = [];
  for (const attr of LAZY_SRC_ATTRS) {
    const v = getAttr(el, attr);
    if (v && v.trim()) candidates.push(v);
  }
  const src = getAttr(el, 'src');
  if (src && !isPlaceholderSrc(src)) candidates.push(src);
  const srcset = getAttr(el, 'srcset') || getAttr(el, 'data-srcset');
  if (srcset) candidates.push(firstSrcsetUrl(srcset));
  if (src && isPlaceholderSrc(src)) candidates.push(src);

  for (const raw of candidates) {
    const resolved = resolveImageUrl(decodeEntities(raw), baseUrl);
    if (resolved) return resolved;
  }
  return '';
}

function removeLazyAttrs(el) {
  for (const attr of LAZY_SRC_ATTRS) el.removeAttribute(attr);
  el.removeAttribute('data-srcset');
  el.removeAttribute('data-lazy');
  el.removeAttribute('data-original-src');
  el.removeAttribute('srcset');
  el.removeAttribute('sizes');
}

/** 净化前：重写图片 / 链接 / 媒体地址，处理懒加载与跟踪像素。 */
function preprocessDom(doc, baseUrl) {
  const body = doc.body;
  if (!body) return;

  // 图片
  for (const img of Array.from(body.querySelectorAll('img'))) {
    const url = pickImageUrl(img, baseUrl);
    const probe = url || getAttr(img, 'src') || '';
    if (!url || isTrackingPixel(img, probe)) {
      img.remove();
      continue;
    }
    removeLazyAttrs(img);
    img.setAttribute('src', url);
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');
  }

  // picture / video / audio 里的 source
  for (const source of Array.from(body.querySelectorAll('source'))) {
    const parent = source.parentElement;
    const isPicture = parent && parent.localName === 'picture';
    const raw = getAttr(source, 'src') || firstSrcsetUrl(getAttr(source, 'srcset'));
    const resolved = isPicture ? resolveImageUrl(decodeEntities(raw || ''), baseUrl) : resolveMediaUrl(decodeEntities(raw || ''), baseUrl);
    removeLazyAttrs(source);
    if (!resolved) {
      source.remove();
      continue;
    }
    source.setAttribute('src', resolved);
  }

  // video / audio
  for (const media of Array.from(body.querySelectorAll('video, audio'))) {
    const src = getAttr(media, 'src');
    if (src != null) {
      const resolved = resolveMediaUrl(decodeEntities(src), baseUrl);
      if (resolved) media.setAttribute('src', resolved);
      else media.removeAttribute('src');
    }
    const poster = getAttr(media, 'poster');
    if (poster != null) {
      const resolved = resolveMediaUrl(decodeEntities(poster), baseUrl);
      if (resolved) media.setAttribute('poster', resolved);
      else media.removeAttribute('poster');
    }
  }

  // 链接
  for (const a of Array.from(body.querySelectorAll('a'))) {
    const href = getAttr(a, 'href');
    const resolved = href == null ? '' : resolveLinkUrl(decodeEntities(href), baseUrl);
    if (resolved) {
      a.setAttribute('href', resolved);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer nofollow');
    } else {
      a.removeAttribute('href');
    }
  }

  // cite 属性（blockquote / del / ins）
  for (const el of Array.from(body.querySelectorAll('[cite]'))) {
    const resolved = resolveLinkUrl(decodeEntities(getAttr(el, 'cite') || ''), baseUrl);
    if (resolved) el.setAttribute('cite', resolved);
    else el.removeAttribute('cite');
  }
}

/** 属性是否允许出现在某个标签上。 */
function isAttrAllowed(tag, attr) {
  if (attr.startsWith('on')) return false;
  if (BASE_ATTRS.includes(attr)) return true;
  const extra = TAG_ATTRS[tag];
  return Boolean(extra && extra.includes(attr));
}

function isMediaElement(el) {
  return el.matches && el.matches('img, video, audio, source, picture');
}

function unwrapElement(el) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

function hasMeaningfulContent(el) {
  const text = String(el.textContent || '').replace(/\u00a0/g, ' ').trim();
  if (text) return true;
  return Boolean(el.querySelector && el.querySelector('img, video, audio, source, picture'));
}

/** 净化后：按标签限制属性、二次校验 URL、补充 target/rel/lazy、清理空节点。 */
function postprocessDom(doc, baseUrl) {
  const body = doc.body;
  if (!body) return;

  // 1) 按标签过滤属性 + 校验 URL
  for (const el of Array.from(body.querySelectorAll('*'))) {
    if (!el.parentNode) continue;
    const tag = el.localName ? el.localName.toLowerCase() : el.nodeName.toLowerCase();
    if (!ALLOWED_TAG_SET.has(tag)) {
      unwrapElement(el);
      continue;
    }
    for (const attr of Array.from(el.attributes || [])) {
      const name = attr.name.toLowerCase();
      if (!isAttrAllowed(tag, name)) {
        el.removeAttribute(attr.name);
      }
    }
    // code / pre 的 class 只保留语言提示，防止通过 class 注入样式或脚本钩子
    if (el.hasAttribute('class')) {
      const safeClass = sanitizeLanguageClass(tag, getAttr(el, 'class'));
      if (safeClass) el.setAttribute('class', safeClass);
      else el.removeAttribute('class');
    }
    if (tag === 'img') {
      const src = getAttr(el, 'src');
      const resolved = src == null ? '' : resolveImageUrl(decodeEntities(src), baseUrl);
      if (!resolved || isTrackingPixel(el, resolved)) {
        el.remove();
        continue;
      }
      el.setAttribute('src', resolved);
      el.setAttribute('loading', 'lazy');
      el.setAttribute('decoding', 'async');
      el.setAttribute('referrerpolicy', 'no-referrer');
    } else if (tag === 'a') {
      const href = getAttr(el, 'href');
      const resolved = href == null ? '' : resolveLinkUrl(decodeEntities(href), baseUrl);
      if (!resolved) {
        el.removeAttribute('href');
      } else {
        el.setAttribute('href', resolved);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer nofollow');
      }
    } else if (tag === 'source') {
      const parentTag = el.parentElement ? el.parentElement.localName : '';
      const src = getAttr(el, 'src');
      const resolved = src == null ? '' : (parentTag === 'picture' ? resolveImageUrl(decodeEntities(src), baseUrl) : resolveMediaUrl(decodeEntities(src), baseUrl));
      if (resolved) el.setAttribute('src', resolved);
      else el.removeAttribute('src');
    } else if (tag === 'video' || tag === 'audio') {
      for (const attrName of ['src', 'poster']) {
        if (attrName === 'poster' && tag === 'audio') {
          el.removeAttribute(attrName);
          continue;
        }
        const raw = getAttr(el, attrName);
        if (raw == null) continue;
        const resolved = resolveMediaUrl(decodeEntities(raw), baseUrl);
        if (resolved) el.setAttribute(attrName, resolved);
        else el.removeAttribute(attrName);
      }
    } else if (el.hasAttribute('cite')) {
      const resolved = resolveLinkUrl(decodeEntities(getAttr(el, 'cite') || ''), baseUrl);
      if (resolved) el.setAttribute('cite', resolved);
      else el.removeAttribute('cite');
    }
  }

  // 2) 清理空媒体元素
  for (const source of Array.from(body.querySelectorAll('source'))) {
    if (!getAttr(source, 'src')) source.remove();
  }
  for (const media of Array.from(body.querySelectorAll('video, audio'))) {
    if (!media.parentNode) continue;
    const hasSrc = Boolean(getAttr(media, 'src'));
    const hasSource = Boolean(media.querySelector('source[src]'));
    const hasPoster = media.localName === 'video' && Boolean(getAttr(media, 'poster'));
    if (!hasSrc && !hasSource && !hasPoster) media.remove();
  }
  for (const picture of Array.from(body.querySelectorAll('picture'))) {
    if (!picture.querySelector('img')) picture.remove();
  }

  // 3) 空链接：无 href 的解包；有 href 但没有内容的移除
  for (const a of Array.from(body.querySelectorAll('a'))) {
    if (!a.parentNode) continue;
    if (!getAttr(a, 'href')) {
      if (hasMeaningfulContent(a)) unwrapElement(a);
      else a.remove();
      continue;
    }
    if (!hasMeaningfulContent(a)) a.remove();
  }

  // 4) 空段落：没有文本也没有媒体的 <p> 移除（含只有 <br> 的空段落）
  for (const p of Array.from(body.querySelectorAll('p'))) {
    if (!p.parentNode) continue;
    const text = String(p.textContent || '').replace(/\u00a0/g, ' ').trim();
    if (!text && !p.querySelector('img, video, audio, source, picture')) p.remove();
  }
}

function serializeBody(doc) {
  return doc && doc.body ? doc.body.innerHTML : '';
}

/** 浏览器 / jsdom 环境下的主净化流程。 */
function sanitizeWithDom(html, baseUrl, win, purifier) {
  let doc;
  try {
    doc = parseHtml(win, html);
  } catch {
    return sanitizeWithoutDom(html, baseUrl);
  }
  preprocessDom(doc, baseUrl);
  const preHtml = serializeBody(doc);
  let clean;
  try {
    clean = purifier.sanitize(preHtml, PURIFY_CONFIG);
  } catch {
    return sanitizeWithoutDom(html, baseUrl);
  }
  if (!clean || typeof clean !== 'string') return '';
  let outDoc;
  try {
    outDoc = parseHtml(win, clean);
  } catch {
    return clean;
  }
  postprocessDom(outDoc, baseUrl);
  const finalHtml = serializeBody(outDoc);
  if (!finalHtml) return '';
  try {
    // 二次净化：确保后处理引入的属性 / 节点同样安全。
    return purifier.sanitize(finalHtml, PURIFY_CONFIG) || '';
  } catch {
    return finalHtml;
  }
}

/* ------------------------------------------------------------------ */
/* 无 DOM 环境的保守回退                                               */
/* ------------------------------------------------------------------ */

const DANGEROUS_BLOCK_RE = /<(script|style|iframe|object|embed|svg|math|template|noscript|textarea|select|form|title|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_SINGLE_RE = /<\/?(?:script|style|iframe|object|embed|form|input|button|textarea|select|option|link|meta|base|svg|math|template|noscript|frame|frameset|applet|canvas)\b[^>]*>/gi;
const TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'=<>`]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTR_RE = /([^\s"'=<>`\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const VOID_TAGS = new Set(['br', 'hr', 'img', 'source']);

function parseAttrs(attrText) {
  const map = new Map();
  if (!attrText) return map;
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(attrText))) {
    const name = m[1].toLowerCase();
    const raw = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
    map.set(name, decodeEntities(raw));
  }
  return map;
}

function buildAttrString(tag, attrs) {
  let out = '';
  for (const [name, value] of attrs) {
    if (!isAttrAllowed(tag, name)) continue;
    if (value == null || value === '') continue;
    if (name === 'class') {
      const safeClass = sanitizeLanguageClass(tag, value);
      if (!safeClass) continue;
      out += ` class="${escapeHtml(safeClass)}"`;
      continue;
    }
    out += ` ${name}="${escapeHtml(value)}"`;
  }
  return out;
}

/**
 * 无 DOM 回退：只保留白名单标签与属性，重写 URL，转义残留的 `<`。
 * 不追求完整的 DOM 语义，但保证输出不包含脚本 / 事件属性 / 危险协议。
 */
function sanitizeWithoutDom(html, baseUrl) {
  let source = String(html ?? '');
  source = source.replace(/<!--[\s\S]*?-->/g, '');
  source = source.replace(DANGEROUS_BLOCK_RE, '');
  source = source.replace(DANGEROUS_SINGLE_RE, '');

  let out = '';
  let lastIndex = 0;
  let m;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(source))) {
    const text = source.slice(lastIndex, m.index);
    if (text) out += text.replace(/</g, '&lt;');
    lastIndex = TAG_RE.lastIndex;
    const isClose = m[0].startsWith('</');
    const tag = m[1].toLowerCase();
    const attrText = m[2] || '';
    if (!ALLOWED_TAG_SET.has(tag)) continue;
    if (isClose) {
      if (!VOID_TAGS.has(tag)) out += `</${tag}>`;
      continue;
    }
    const attrs = parseAttrs(attrText);
    if (tag === 'img') {
      let raw = '';
      for (const lazy of LAZY_SRC_ATTRS) {
        if (attrs.get(lazy)) { raw = attrs.get(lazy); break; }
      }
      if (!raw) raw = attrs.get('src') || '';
      if (!raw) raw = firstSrcsetUrl(attrs.get('srcset') || '');
      const resolved = resolveImageUrl(raw, baseUrl);
      const dims = { width: Number.parseFloat(attrs.get('width') || ''), height: Number.parseFloat(attrs.get('height') || '') };
      const tracking = isTrackingPixel(
        { getAttribute: (n) => (n === 'width' ? attrs.get('width') : n === 'height' ? attrs.get('height') : attrs.get(n)) || null },
        resolved || raw,
      );
      if (!resolved || tracking) continue;
      const clean = new Map();
      for (const key of ['alt', 'title', 'width', 'height', 'lang', 'dir']) {
        if (attrs.has(key)) clean.set(key, attrs.get(key));
      }
      clean.set('src', resolved);
      clean.set('loading', 'lazy');
      clean.set('decoding', 'async');
      clean.set('referrerpolicy', 'no-referrer');
      out += `<img${buildAttrString('img', clean)}>`;
      continue;
    }
    if (tag === 'a') {
      const resolved = resolveLinkUrl(attrs.get('href') || '', baseUrl);
      if (!resolved) continue; // 无有效链接：丢弃标签，保留文本
      const clean = new Map();
      for (const key of ['title', 'lang', 'dir']) if (attrs.has(key)) clean.set(key, attrs.get(key));
      clean.set('href', resolved);
      clean.set('target', '_blank');
      clean.set('rel', 'noopener noreferrer nofollow');
      out += `<a${buildAttrString('a', clean)}>`;
      continue;
    }
    if (tag === 'source') {
      const parentIsPicture = false;
      const raw = attrs.get('src') || firstSrcsetUrl(attrs.get('srcset') || '');
      const resolved = parentIsPicture ? resolveImageUrl(raw, baseUrl) : resolveMediaUrl(raw, baseUrl);
      if (!resolved) continue;
      out += `<source src="${escapeHtml(resolved)}"${attrs.get('type') ? ` type="${escapeHtml(attrs.get('type'))}"` : ''}>`;
      continue;
    }
    const clean = new Map();
    for (const [key, value] of attrs) {
      if (!isAttrAllowed(tag, key)) continue;
      if (key === 'href' || key === 'cite') {
        const resolved = resolveLinkUrl(value, baseUrl);
        if (resolved) clean.set(key, resolved);
      } else if (key === 'src' || key === 'poster') {
        const resolved = resolveMediaUrl(value, baseUrl);
        if (resolved) clean.set(key, resolved);
      } else {
        clean.set(key, value);
      }
    }
    if (tag === 'video' || tag === 'audio') {
      if (attrs.has('poster') && tag === 'audio') clean.delete('poster');
    }
    out += `<${tag}${buildAttrString(tag, clean)}>`;
  }
  const tail = source.slice(lastIndex);
  if (tail) out += tail.replace(/</g, '&lt;');

  // 清理空段落 / 空链接。
  out = out.replace(/<p>\s*(?:<br\s*\/?>\s*)*<\/p>/gi, '');
  out = out.replace(/<a\b[^>]*>\s*<\/a>/gi, '');
  return out;
}

/**
 * 净化文章 HTML。
 *
 * @param {string} html 原始 HTML
 * @param {{ baseUrl?: string, window?: Window }} [options]
 * @returns {string} 安全 HTML
 */
export function sanitizeArticleHtml(html, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const baseUrl = typeof opts.baseUrl === 'string' ? opts.baseUrl.trim() : '';
  const input = html == null ? '' : String(html);
  if (!input.trim()) return '';

  const win = opts.window
    || (typeof globalThis !== 'undefined' && globalThis.window && globalThis.window.document ? globalThis.window : null);

  if (win && win.document) {
    const purifier = getPurifierCached(win);
    if (purifier) return sanitizeWithDom(input, baseUrl, win, purifier);
  }
  return sanitizeWithoutDom(input, baseUrl);
}

export default sanitizeArticleHtml;
