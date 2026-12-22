/**
 * 拾光 RSS — 正文提取
 *
 * 使用 vendor/readability.js（Mozilla Readability）提取文章主体，再用
 * sanitizeArticleHtml 净化并重写链接 / 图片；Readability 失败时回退到
 * article / main / .post-content 等常见选择器。
 *
 * 任何情况下都不抛异常：失败返回 { ok: false, error, title, ... }。
 */

import { Readability } from '../../vendor/readability.js';
import { sanitizeArticleHtml } from './sanitize.js';
import {
  decodeEntities,
  estimateReadingTime,
  normalizeWhitespace,
  stripHtml,
  truncate,
} from './utils.js';

/** 少于该字符数视为“内容过短 / 提取失败”。 */
const MIN_CONTENT_LENGTH = 80;
const MAX_EXCERPT_LENGTH = 300;

/** Readability 失败时的回退选择器（按优先级；取文本最长的候选）。 */
const FALLBACK_SELECTORS = [
  'article',
  '[itemprop="articleBody"]',
  '.post-content',
  '.entry-content',
  '.article-content',
  '.article-body',
  '.post-body',
  '.entry-body',
  '.content-body',
  'main article',
  'main',
  '.post',
  '#content',
];

/** 回退提取时先移除的噪音节点。 */
const FALLBACK_NOISE_SELECTOR = [
  'script', 'style', 'noscript', 'iframe', 'form', 'svg', 'canvas', 'template',
  'nav', 'aside', 'footer', 'header',
  '.share', '.social', '.comments', '.comment', '.related',
  '.advertisement', '.ad', '.ads', '.newsletter', '.breadcrumb', '.breadcrumbs',
].join(', ');

const READABILITY_OPTIONS = Object.freeze({
  charThreshold: 120,
  keepClasses: false,
  disableJSONLD: false,
});

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanTitle(value) {
  return normalizeWhitespace(decodeEntities(String(value ?? '')));
}

function cleanInline(value) {
  return normalizeWhitespace(stripHtml(decodeEntities(String(value ?? ''))));
}

function emptyResult(extra = {}) {
  return {
    title: '',
    contentHtml: '',
    contentText: '',
    excerpt: '',
    byline: '',
    siteName: '',
    length: 0,
    readingTime: 1,
    ok: false,
    error: '没有提取到可读的正文，可能页面需要登录或由脚本渲染',
    ...extra,
  };
}

/** 读取 meta[property|name] 的 content。 */
function metaContent(doc, keys) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return '';
  const wanted = keys.map((key) => key.toLowerCase());
  let nodes = [];
  try {
    nodes = Array.from(doc.querySelectorAll('meta'));
  } catch {
    return '';
  }
  for (const meta of nodes) {
    const key = String(meta.getAttribute('property') || meta.getAttribute('name') || '').trim().toLowerCase();
    if (!wanted.includes(key)) continue;
    const content = meta.getAttribute('content');
    if (content && content.trim()) return content.trim();
  }
  return '';
}

function textOfElement(doc, selector) {
  if (!doc || typeof doc.querySelector !== 'function') return '';
  try {
    const el = doc.querySelector(selector);
    if (!el) return '';
    return String(el.textContent || '').trim();
  } catch {
    return '';
  }
}

function fallbackTitle(doc) {
  return cleanTitle(
    metaContent(doc, ['og:title', 'twitter:title'])
    || textOfElement(doc, 'title')
    || textOfElement(doc, 'h1'),
  );
}

function fallbackByline(doc) {
  const meta = metaContent(doc, ['author', 'article:author', 'parsely-author', 'twitter:creator']);
  if (meta) return cleanInline(meta);
  const el = textOfElement(doc, '[rel="author"], .author, .byline, .post-author');
  return cleanInline(el);
}

function fallbackSiteName(doc) {
  return cleanInline(
    metaContent(doc, ['og:site_name', 'application-name', 'twitter:site'])
    || textOfElement(doc, '.site-title, .site-name, .logo'),
  );
}

function fallbackExcerpt(doc) {
  return truncate(cleanInline(metaContent(doc, ['og:description', 'description', 'twitter:description'])), MAX_EXCERPT_LENGTH);
}

/** 从常见容器里选正文最长的候选；返回 { html, text } 或 null。 */
function fallbackContent(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  let best = null;
  for (const selector of FALLBACK_SELECTORS) {
    let nodes;
    try {
      nodes = Array.from(doc.querySelectorAll(selector));
    } catch {
      continue;
    }
    for (const node of nodes) {
      let clone;
      try {
        clone = node.cloneNode(true);
        if (clone.querySelectorAll) {
          for (const noise of Array.from(clone.querySelectorAll(FALLBACK_NOISE_SELECTOR))) {
            noise.remove();
          }
        }
      } catch {
        continue;
      }
      const text = normalizeWhitespace(clone.textContent || '');
      if (text.length < MIN_CONTENT_LENGTH) continue;
      if (!best || text.length > best.text.length) {
        let html = '';
        try {
          html = clone.innerHTML || '';
        } catch {
          html = '';
        }
        best = { html, text };
      }
    }
  }
  return best;
}

function parseHtmlWithWindow(win, html) {
  const source = String(html ?? '');
  if (win && typeof win.DOMParser === 'function') {
    try {
      return new win.DOMParser().parseFromString(source, 'text/html');
    } catch {
      /* fall through */
    }
  }
  if (win && win.document && win.document.implementation) {
    try {
      const doc = win.document.implementation.createHTMLDocument('');
      doc.body.innerHTML = source;
      return doc;
    } catch {
      /* ignore */
    }
  }
  if (typeof DOMParser !== 'undefined') {
    try {
      return new DOMParser().parseFromString(source, 'text/html');
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** 给克隆文档注入 <base>，让 Readability 能把相对链接转成绝对地址。 */
function ensureBase(doc, pageUrl) {
  if (!doc || !/^https?:\/\//i.test(pageUrl || '')) return;
  try {
    if (doc.baseURI && /^https?:\/\//i.test(doc.baseURI)) return;
  } catch {
    /* ignore */
  }
  try {
    const head = doc.head || doc.querySelector('head');
    if (!head) return;
    const base = doc.createElement('base');
    base.setAttribute('href', pageUrl);
    head.insertBefore(base, head.firstChild);
  } catch {
    /* ignore */
  }
}

function sanitizeForExtract(html, pageUrl, win) {
  try {
    return sanitizeArticleHtml(String(html || ''), { baseUrl: pageUrl || '', window: win || undefined });
  } catch {
    return '';
  }
}

/**
 * 从 HTML 提取正文。
 *
 * @param {string} html 页面 HTML
 * @param {string} url 页面地址（用于解析相对链接 / 图片）
 * @param {{ document?: Document, window?: Window }} [options]
 * @returns {{ title:string, contentHtml:string, contentText:string, excerpt:string,
 *   byline:string, siteName:string, length:number, readingTime:number, ok:boolean, error:string }}
 */
export function extractArticle(html, url, options = {}) {
  const opts = isObject(options) ? options : {};
  const pageUrl = typeof url === 'string' ? url.trim() : '';
  let win = opts.window || null;
  const providedDoc = opts.document && opts.document.documentElement ? opts.document : null;

  if (!win && providedDoc && providedDoc.defaultView) win = providedDoc.defaultView;
  if (!win && typeof globalThis !== 'undefined' && globalThis.window && globalThis.window.document) {
    win = globalThis.window;
  }

  try {
    let sourceDoc = providedDoc;
    if (!sourceDoc) {
      const sourceHtml = html == null ? '' : String(html);
      if (!sourceHtml.trim()) {
        return emptyResult({ error: '页面内容为空，无法提取正文' });
      }
      sourceDoc = parseHtmlWithWindow(win, sourceHtml);
      if (!sourceDoc || !sourceDoc.documentElement) {
        return emptyResult({ error: '当前环境不支持解析 HTML 文档' });
      }
    }

    // 元数据回退值（在 Readability 改动 DOM 之前先取好）
    const fbTitle = fallbackTitle(sourceDoc);
    const fbByline = fallbackByline(sourceDoc);
    const fbSiteName = fallbackSiteName(sourceDoc);
    const fbExcerpt = fallbackExcerpt(sourceDoc);
    const fallback = fallbackContent(sourceDoc);

    // Readability 会改动 DOM：传入的 document 先克隆，避免污染调用方。
    let workDoc = sourceDoc;
    if (providedDoc) {
      try {
        const cloned = providedDoc.cloneNode(true);
        if (cloned && cloned.documentElement) workDoc = cloned;
      } catch {
        workDoc = sourceDoc;
      }
    }
    ensureBase(workDoc, pageUrl);

    let article = null;
    try {
      const reader = new Readability(workDoc, { ...READABILITY_OPTIONS });
      article = reader.parse();
    } catch {
      article = null;
    }

    const readabilityHtml = article && typeof article.content === 'string' ? article.content : '';
    const readabilityText = readabilityHtml
      ? normalizeWhitespace(stripHtml(readabilityHtml))
      : normalizeWhitespace(String(article?.textContent || ''));

    let chosen = null;
    if (readabilityHtml && readabilityText.length >= MIN_CONTENT_LENGTH) {
      chosen = {
        html: readabilityHtml,
        title: cleanTitle(article?.title) || fbTitle,
        byline: cleanInline(article?.byline) || fbByline,
        siteName: cleanInline(article?.siteName) || fbSiteName,
        excerpt: truncate(cleanInline(article?.excerpt) || fbExcerpt, MAX_EXCERPT_LENGTH),
      };
    } else if (fallback) {
      chosen = {
        html: fallback.html,
        title: fbTitle,
        byline: fbByline,
        siteName: fbSiteName,
        excerpt: truncate(fbExcerpt || fallback.text, MAX_EXCERPT_LENGTH),
      };
    }

    const title = chosen?.title || fbTitle;
    if (!chosen) {
      return emptyResult({ title, byline: fbByline, siteName: fbSiteName, excerpt: fbExcerpt });
    }

    const contentHtml = sanitizeForExtract(chosen.html, pageUrl, win);
    let contentText = normalizeWhitespace(stripHtml(contentHtml));
    // 若净化后内容过短，尝试回退候选（例如 Readability 只抓到了图注）。
    if (contentText.length < MIN_CONTENT_LENGTH && fallback && fallback.html && fallback.html !== chosen.html) {
      const fallbackSanitized = sanitizeForExtract(fallback.html, pageUrl, win);
      const fallbackText = normalizeWhitespace(stripHtml(fallbackSanitized));
      if (fallbackText.length > contentText.length) {
        const finalHtml = fallbackSanitized;
        const finalText = fallbackText;
        if (finalText.length >= MIN_CONTENT_LENGTH) {
          return {
            title: fbTitle || title,
            contentHtml: finalHtml,
            contentText: finalText,
            excerpt: truncate(fbExcerpt || finalText, MAX_EXCERPT_LENGTH),
            byline: fbByline,
            siteName: fbSiteName,
            length: finalText.length,
            readingTime: estimateReadingTime(finalText),
            ok: true,
            error: '',
          };
        }
      }
    }

    if (contentText.length < MIN_CONTENT_LENGTH || !contentHtml) {
      return emptyResult({
        title,
        byline: chosen.byline || fbByline,
        siteName: chosen.siteName || fbSiteName,
        excerpt: chosen.excerpt || fbExcerpt,
      });
    }

    const excerpt = truncate(chosen.excerpt || contentText, MAX_EXCERPT_LENGTH);
    return {
      title,
      contentHtml,
      contentText,
      excerpt,
      byline: chosen.byline || '',
      siteName: chosen.siteName || '',
      length: contentText.length,
      readingTime: estimateReadingTime(contentText),
      ok: true,
      error: '',
    };
  } catch {
    return emptyResult({ title: '' });
  }
}

export default extractArticle;
